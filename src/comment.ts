import * as core from "@actions/core";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  buildCommentBody,
  prArtifactName,
  publishPullRequestArtifact,
  upsertPullRequestComment,
} from "./comment-api.js";
import { buildSummaryCommentBody, parseJsonReport } from "./comment-summary.js";

/** The PR head commit from the triggering `pull_request` event, if it matches this PR. */
function eventHeadSha(pullRequestNumber: number): string | undefined {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) return undefined;
  try {
    const event = JSON.parse(fs.readFileSync(eventPath, "utf8")) as {
      pull_request?: { number?: number; head?: { sha?: string } };
    };
    return event.pull_request?.number === pullRequestNumber
      ? event.pull_request.head?.sha
      : undefined;
  } catch {
    return undefined;
  }
}

async function run(): Promise<void> {
  const token = core.getInput("github_token", { required: true });
  const repository = process.env.GITHUB_REPOSITORY || "";
  const pullRequestNumber = Number(core.getInput("pull_request_number", { required: true }));
  const reportPath = core.getInput("report_path", { required: true });
  const report = fs.readFileSync(reportPath, "utf8");
  const serverUrl = (process.env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  const apiUrl = process.env.GITHUB_API_URL || "https://api.github.com";
  const runId = process.env.GITHUB_RUN_ID;
  if (!repository || !runId) {
    throw new Error("GITHUB_REPOSITORY and GITHUB_RUN_ID must be set by GitHub Actions");
  }

  const artifactUrl = core.getInput("artifact_url");
  if (artifactUrl && new URL(artifactUrl).origin !== new URL(serverUrl).origin) {
    throw new Error("Report artifact URL must use the current GitHub server");
  }

  const commentKey = core.getInput("comment_key");
  const links = {
    runUrl: `${serverUrl}/${repository}/actions/runs/${runId}`,
    ...(artifactUrl ? { artifactUrl } : {}),
  };

  // Pull request artifacts are a public preview: any failure is a warning, and
  // the comment falls back to carrying the report itself.
  let prArtifactUrl: string | undefined;
  if (core.getInput("pr_artifact").trim().toLowerCase() === "true") {
    let published: { url: string; created: boolean; name: string } | undefined;
    try {
      const name = prArtifactName(core.getInput("pr_artifact_name"), commentKey);
      const result = await publishPullRequestArtifact({
        token,
        repository,
        pullRequestNumber,
        name,
        body: report,
        commitOid: core.getInput("head_sha").trim() || eventHeadSha(pullRequestNumber),
        apiUrl,
        serverUrl,
      });
      published = { ...result, name };
    } catch (error) {
      core.warning(
        `Could not publish the pull request artifact, so the comment will include the report instead: ${error}`
      );
    }
    if (published) {
      prArtifactUrl = published.url;
      core.info(
        `${published.created ? "Created" : "Updated"} pull request artifact "${published.name}": ${prArtifactUrl}`
      );
      core.setOutput("pr_artifact_url", prArtifactUrl);
    }
  }

  let body: string | undefined;
  if (prArtifactUrl) {
    const jsonPath =
      core.getInput("json_report_path") ||
      path.join(path.dirname(reportPath), "mcp-diff-report.json");
    const jsonReport = fs.existsSync(jsonPath)
      ? parseJsonReport(fs.readFileSync(jsonPath, "utf8"))
      : null;
    if (jsonReport) {
      body = buildSummaryCommentBody(jsonReport, { ...links, prArtifactUrl }, commentKey);
    } else {
      core.warning(`No usable JSON report at ${jsonPath}; the comment will include the report.`);
    }
  }
  body ??= buildCommentBody(
    report,
    { ...links, ...(prArtifactUrl ? { prArtifactUrl } : {}) },
    commentKey
  );

  await upsertPullRequestComment({
    token,
    repository,
    pullRequestNumber,
    commentAuthor: core.getInput("comment_author") || undefined,
    commentKey,
    body,
    apiUrl,
  });
  const label = commentKey.trim() ? ` (${commentKey.trim()})` : "";
  core.info(`Updated MCP diff comment${label} on ${repository}#${pullRequestNumber}`);
}

run().catch((error: unknown) => {
  core.setFailed(`Failed to update MCP diff pull request comment: ${error}`);
});
