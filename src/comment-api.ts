import { createHash } from "node:crypto";
export const COMMENT_MARKER = "<!-- mcp-server-diff -->";

const COMMENT_KEY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Returns the hidden marker that identifies a sticky comment. Each key gets its
 * own marker, so several diffs on one PR keep separate comments.
 */
export function commentMarker(commentKey?: string): string {
  const key = commentKey?.trim();
  if (!key) return COMMENT_MARKER;
  if (!COMMENT_KEY_PATTERN.test(key)) {
    throw new Error("Comment key must be 1-64 characters of letters, digits, '.', '_' or '-'");
  }
  return `<!-- mcp-server-diff:${key} -->`;
}

function firstLine(body: string): string {
  return body.split("\n", 1)[0].trimEnd();
}

interface GitHubIssueComment {
  id: number;
  body?: string | null;
  user?: { login?: string | null } | null;
}

export interface PullRequestCommentOptions {
  token: string;
  repository: string;
  pullRequestNumber: number;
  commentAuthor?: string;
  commentKey?: string;
  body: string;
  apiUrl: string;
  fetchImpl?: typeof fetch;
}

export interface CommentLinks {
  runUrl: string;
  artifactUrl?: string;
  prArtifactUrl?: string;
}

function repositoryPath(repository: string): string {
  const parts = repository.split("/");
  if (parts.length !== 2 || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid repository name: ${repository}`);
  }
  return parts.map(encodeURIComponent).join("/");
}

function endpoint(apiUrl: string, path: string): string {
  const base = new URL(`${apiUrl.replace(/\/+$/, "")}/`);
  return new URL(path, base).toString();
}

async function assertResponse(response: Response): Promise<void> {
  if (response.ok) return;
  const detail = (await response.text()).slice(0, 500);
  throw new Error(`GitHub API request failed (${response.status})${detail ? `: ${detail}` : ""}`);
}

async function findExistingComment(
  requestUrl: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  commentAuthor: string,
  marker: string
): Promise<number | null> {
  let page = 1;
  while (true) {
    const url = new URL(requestUrl);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));

    const response = await fetchImpl(url.toString(), { headers });
    await assertResponse(response);
    const comments: unknown = await response.json();
    if (!Array.isArray(comments)) {
      throw new Error("GitHub API returned an invalid pull request comments list");
    }

    const existing = (comments as GitHubIssueComment[]).find(
      (comment) =>
        comment.user?.login === commentAuthor &&
        typeof comment.body === "string" &&
        firstLine(comment.body) === marker
    );
    if (existing) return existing.id;
    if (comments.length < 100) return null;
    page += 1;
  }
}

export function buildCommentBody(report: string, links: CommentLinks, commentKey?: string): string {
  const marker = commentMarker(commentKey);
  const maxReportLength = 55_000;
  const truncatedNote = links.artifactUrl ? "see the full report artifact" : "see the Actions run";
  const content =
    report.length > maxReportLength
      ? `${report.slice(0, maxReportLength)}\n\n_Report truncated; ${truncatedNote}._`
      : report;
  const lines = [marker, ""];
  if (marker !== COMMENT_MARKER) {
    lines.push(`**MCP server diff: \`${commentKey?.trim()}\`**`, "");
  }
  if (links.prArtifactUrl) {
    lines.push(`[View the full report on the pull request](${links.prArtifactUrl})`);
  }
  lines.push(`[View the Actions run and summary](${links.runUrl})`);
  if (links.artifactUrl) {
    lines.push(`[Download the full report artifact](${links.artifactUrl})`);
  }
  lines.push("", content);
  return lines.join("\n");
}

export async function upsertPullRequestComment(options: PullRequestCommentOptions): Promise<void> {
  if (!options.token) throw new Error("A GitHub token is required");
  if (!Number.isSafeInteger(options.pullRequestNumber) || options.pullRequestNumber < 1) {
    throw new Error("Pull request number must be a positive integer");
  }
  const marker = commentMarker(options.commentKey);
  if (firstLine(options.body) !== marker) {
    throw new Error("Pull request comment body must start with the action marker");
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const commentAuthor = options.commentAuthor || "github-actions[bot]";
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${options.token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
  const commentsUrl = endpoint(
    options.apiUrl,
    `repos/${repositoryPath(options.repository)}/issues/${options.pullRequestNumber}/comments`
  );
  const existingCommentId = await findExistingComment(
    commentsUrl,
    headers,
    fetchImpl,
    commentAuthor,
    marker
  );
  const url = existingCommentId
    ? endpoint(
        options.apiUrl,
        `repos/${repositoryPath(options.repository)}/issues/comments/${existingCommentId}`
      )
    : commentsUrl;
  const response = await fetchImpl(url, {
    method: existingCommentId ? "PATCH" : "POST",
    headers,
    body: JSON.stringify({ body: options.body }),
  });
  await assertResponse(response);
}

/** REST API version for the pull request artifacts preview endpoints. */
export const PR_ARTIFACTS_API_VERSION = "2026-03-10";
const DEFAULT_PR_ARTIFACT_NAME = "mcp-diff";
const MAX_PR_ARTIFACT_NAME_LENGTH = 231;

/**
 * Returns a pull request artifact name the API accepts: it must start with a
 * letter or number, end with a letter, number or combining mark, and contain
 * only letters, numbers, combining marks, spaces, periods, hyphens and
 * underscores (up to 231 characters). Names made up only of digits are read as
 * artifact numbers, so they get a prefix.
 */
export function prArtifactName(name?: string, commentKey?: string): string {
  const raw = name?.trim() || commentKey?.trim() || DEFAULT_PR_ARTIFACT_NAME;
  const trimEnds = (value: string) =>
    value.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[^\p{L}\p{N}\p{M}]+$/u, "");
  let cleaned = trimEnds(raw.replace(/[^\p{L}\p{N}\p{M} ._-]/gu, ""));
  if (/^[0-9]+$/.test(cleaned)) cleaned = `${DEFAULT_PR_ARTIFACT_NAME}-${cleaned}`;
  if (!trimEnds(cleaned)) {
    throw new Error(`Pull request artifact name "${raw}" has no usable characters`);
  }
  if (cleaned === raw && raw.length <= MAX_PR_ARTIFACT_NAME_LENGTH) return raw;
  // Cleaning can map distinct names to the same one (e.g. "self-test" and
  // "self-test."), so changed names get a suffix derived from the original.
  const suffix = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  const stem = trimEnds(cleaned.slice(0, MAX_PR_ARTIFACT_NAME_LENGTH - suffix.length - 1));
  return `${stem}-${suffix}`;
}

export interface PullRequestArtifactOptions {
  token: string;
  repository: string;
  pullRequestNumber: number;
  name: string;
  body: string;
  commitOid?: string;
  apiUrl: string;
  serverUrl: string;
  fetchImpl?: typeof fetch;
}

export interface PublishedPullRequestArtifact {
  number: number;
  url: string;
  created: boolean;
}

/**
 * Creates or updates the caller's Markdown artifact with this name on a pull
 * request. Pull request artifacts are a public preview, so callers should treat
 * failures as non-fatal. Errors include the permissions GitHub says it accepts.
 */
export async function publishPullRequestArtifact(
  options: PullRequestArtifactOptions
): Promise<PublishedPullRequestArtifact> {
  if (!options.token) throw new Error("A GitHub token is required");
  if (!Number.isSafeInteger(options.pullRequestNumber) || options.pullRequestNumber < 1) {
    throw new Error("Pull request number must be a positive integer");
  }
  if (!options.body.trim()) throw new Error("Pull request artifact body must not be blank");

  const fetchImpl = options.fetchImpl ?? fetch;
  const repo = repositoryPath(options.repository);
  const url = endpoint(
    options.apiUrl,
    `repos/${repo}/pulls/${options.pullRequestNumber}/artifacts/${encodeURIComponent(options.name)}`
  );
  const commitOid =
    options.commitOid && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(options.commitOid)
      ? options.commitOid
      : undefined;
  const response = await fetchImpl(url, {
    method: "PUT",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${options.token}`,
      "X-GitHub-Api-Version": PR_ARTIFACTS_API_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "generic",
      body: options.body,
      ...(commitOid ? { commit_oid: commitOid } : {}),
    }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    const accepted = response.headers.get("x-accepted-github-permissions");
    throw new Error(
      `GitHub API request failed (${response.status})${detail ? `: ${detail}` : ""}` +
        (accepted ? ` [accepted permissions: ${accepted}]` : "")
    );
  }
  const artifact = (await response.json()) as { number?: unknown };
  if (typeof artifact.number !== "number") {
    throw new Error("GitHub API returned an invalid pull request artifact");
  }
  const serverUrl = options.serverUrl.replace(/\/+$/, "");
  return {
    number: artifact.number,
    url: `${serverUrl}/${repo}/pull/${options.pullRequestNumber}/artifacts/${artifact.number}`,
    created: response.status === 201,
  };
}
