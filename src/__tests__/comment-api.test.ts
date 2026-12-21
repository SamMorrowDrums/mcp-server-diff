import { jest } from "@jest/globals";
import {
  buildCommentBody,
  COMMENT_MARKER,
  commentMarker,
  prArtifactName,
  publishPullRequestArtifact,
  upsertPullRequestComment,
} from "../comment-api.js";
import {
  buildSummaryCommentBody,
  MAX_SUMMARY_COMMENT_CHARS,
  parseJsonReport,
  trySummaryCommentBody,
} from "../comment-summary.js";

describe("buildCommentBody", () => {
  it("links to the run summary and report artifact", () => {
    const body = buildCommentBody("# MCP diff", {
      runUrl: "https://github.com/acme/server/actions/runs/123",
      artifactUrl: "https://github.com/acme/server/actions/runs/123/artifacts/456",
    });

    expect(body).toContain(COMMENT_MARKER);
    expect(body).toContain("[View the Actions run and summary]");
    expect(body).toContain("[Download the full report artifact]");
    expect(body).toContain("# MCP diff");
  });

  it("truncates oversized reports while retaining the artifact link", () => {
    const body = buildCommentBody("x".repeat(60_000), {
      runUrl: "https://github.com/acme/server/actions/runs/123",
      artifactUrl: "https://github.com/acme/server/actions/runs/123/artifacts/456",
    });

    expect(body.length).toBeLessThan(56_000);
    expect(body).toContain("_Report truncated; see the full report artifact._");
    expect(body).toContain("artifacts/456");
  });

  it("points truncated reports to the Actions run if there is no artifact URL", () => {
    const body = buildCommentBody("x".repeat(60_000), {
      runUrl: "https://github.com/acme/server/actions/runs/123",
    });

    expect(body).toContain("_Report truncated; see the Actions run._");
    expect(body).not.toContain("artifact");
  });
});

describe("commentMarker", () => {
  it("keeps the original marker when no key is set", () => {
    expect(commentMarker()).toBe(COMMENT_MARKER);
    expect(commentMarker("  ")).toBe(COMMENT_MARKER);
  });

  it("namespaces the marker and heading by key", () => {
    const body = buildCommentBody(
      "# MCP diff",
      { runUrl: "https://github.com/acme/server/actions/runs/123" },
      "all-features"
    );

    expect(body.split("\n")[0]).toBe("<!-- mcp-server-diff:all-features -->");
    expect(body).toContain("**MCP server diff: `all-features`**");
  });

  it("rejects keys that could break the hidden marker", () => {
    expect(() => commentMarker("a -->")).toThrow("Comment key must be");
    expect(() => commentMarker("x".repeat(65))).toThrow("Comment key must be");
  });
});

describe("upsertPullRequestComment", () => {
  const baseOptions = {
    token: "test-token",
    repository: "acme/server",
    pullRequestNumber: 12,
    body: `${COMMENT_MARKER}\n\nDiff report`,
    apiUrl: "https://api.github.com",
  };

  it("does not call GitHub when the token is missing", async () => {
    const fetchImpl = jest.fn<typeof fetch>();

    await expect(
      upsertPullRequestComment({ ...baseOptions, token: "", fetchImpl })
    ).rejects.toThrow("A GitHub token is required");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("surfaces a permissions error instead of treating a forbidden write as success", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(
        new Response("Resource not accessible by integration", { status: 403 })
      );

    await expect(upsertPullRequestComment({ ...baseOptions, fetchImpl })).rejects.toThrow(
      "GitHub API request failed (403): Resource not accessible by integration"
    );
  });

  it("creates a comment when no marked bot comment exists", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ id: 1 }));

    await upsertPullRequestComment({ ...baseOptions, fetchImpl });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/server/issues/12/comments",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("updates the existing sticky bot comment", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 77,
            body: `${COMMENT_MARKER}\nold report`,
            user: { login: "github-actions[bot]" },
          },
        ])
      )
      .mockResolvedValueOnce(Response.json({ id: 77 }));

    await upsertPullRequestComment({ ...baseOptions, fetchImpl });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/server/issues/comments/77",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("uses the configured comment author for custom tokens", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 88,
            body: `${COMMENT_MARKER}\nold report`,
            user: { login: "mcp-diff[bot]" },
          },
        ])
      )
      .mockResolvedValueOnce(Response.json({ id: 88 }));

    await upsertPullRequestComment({
      ...baseOptions,
      commentAuthor: "mcp-diff[bot]",
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/server/issues/comments/88",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("searches later pages before creating a duplicate", async () => {
    const firstPage = Array.from({ length: 100 }, (_, id) => ({
      id,
      body: "unrelated comment",
      user: { login: "github-actions[bot]" },
    }));
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 99,
            body: COMMENT_MARKER,
            user: { login: "github-actions[bot]" },
          },
        ])
      )
      .mockResolvedValueOnce(Response.json({ id: 99 }));

    await upsertPullRequestComment({ ...baseOptions, fetchImpl });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      "https://api.github.com/repos/acme/server/issues/comments/99",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("keeps separate sticky comments for each key", async () => {
    const comments = [
      { id: 1, body: `${COMMENT_MARKER}\nunkeyed`, user: { login: "github-actions[bot]" } },
      {
        id: 2,
        body: "<!-- mcp-server-diff:no-features -->\nother key",
        user: { login: "github-actions[bot]" },
      },
      {
        id: 3,
        body: "<!-- mcp-server-diff:features -->\nprefix of another key",
        user: { login: "github-actions[bot]" },
      },
      {
        id: 4,
        body: "<!-- mcp-server-diff:all-features -->\nold report",
        user: { login: "github-actions[bot]" },
      },
    ];
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(comments))
      .mockResolvedValueOnce(Response.json({ id: 4 }));

    await upsertPullRequestComment({
      ...baseOptions,
      commentKey: "all-features",
      body: "<!-- mcp-server-diff:all-features -->\n\nnew report",
      fetchImpl,
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/server/issues/comments/4",
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("does not reuse keyed comments for the unkeyed comment", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json([
          {
            id: 5,
            body: "<!-- mcp-server-diff:features -->\nkeyed",
            user: { login: "github-actions[bot]" },
          },
        ])
      )
      .mockResolvedValueOnce(Response.json({ id: 6 }));

    await upsertPullRequestComment({ ...baseOptions, fetchImpl });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/server/issues/12/comments",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("rejects a body whose marker does not match the key", async () => {
    const fetchImpl = jest.fn<typeof fetch>();

    await expect(
      upsertPullRequestComment({ ...baseOptions, commentKey: "features", fetchImpl })
    ).rejects.toThrow("must start with the action marker");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("prArtifactName", () => {
  it("defaults to the comment key, then mcp-diff", () => {
    expect(prArtifactName("", "all-features")).toBe("all-features");
    expect(prArtifactName("  ", "")).toBe("mcp-diff");
    expect(prArtifactName("MCP diff report", "all-features")).toBe("MCP diff report");
  });

  it("makes key-derived names valid for the API", () => {
    const valid = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*[\p{L}\p{N}\p{M}]$/u;
    for (const key of [
      "self-test.",
      "_v2_",
      "123",
      "diff/report?#1",
      "x".repeat(300),
      "1".repeat(231) + "x",
    ]) {
      const name = prArtifactName("", key);
      expect(name).toMatch(valid);
      expect(name.length).toBeLessThanOrEqual(231);
      expect(/^[0-9]+$/.test(name)).toBe(false);
    }
    expect(prArtifactName("", "self-test.")).toMatch(/^self-test-[0-9a-f]{8}$/);
    expect(prArtifactName("", "123")).toMatch(/^mcp-diff-123-[0-9a-f]{8}$/);
    expect(() => prArtifactName("---")).toThrow("no usable characters");
  });

  it("never maps distinct keys to the same artifact name", () => {
    const keys = ["self-test", "self-test.", "_self-test", "self/test", "selftest", "v2", "_v2_"];
    const names = keys.map((key) => prArtifactName("", key));

    expect(new Set(names).size).toBe(keys.length);
    expect(prArtifactName("", "self-test.")).toBe(prArtifactName("", "self-test."));
  });
});

describe("publishPullRequestArtifact", () => {
  const options = {
    token: "test-token",
    repository: "acme/server",
    pullRequestNumber: 12,
    name: "all-features",
    body: "# Full report",
    commitOid: "a".repeat(40),
    apiUrl: "https://api.github.com",
    serverUrl: "https://github.com",
  };

  it("PUTs a generic artifact tied to the head commit and returns its URL", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ number: 7 }, { status: 201 }));

    const published = await publishPullRequestArtifact({ ...options, fetchImpl });

    expect(published).toEqual({
      number: 7,
      url: "https://github.com/acme/server/pull/12/artifacts/7",
      created: true,
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/acme/server/pulls/12/artifacts/all-features");
    expect(init?.method).toBe("PUT");
    expect((init?.headers as Record<string, string>)["X-GitHub-Api-Version"]).toBe("2026-03-10");
    expect(JSON.parse(String(init?.body))).toEqual({
      type: "generic",
      body: "# Full report",
      commit_oid: "a".repeat(40),
    });
  });

  it("omits an invalid commit and encodes names with spaces", async () => {
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ number: 3 }));

    const published = await publishPullRequestArtifact({
      ...options,
      name: "MCP diff",
      commitOid: "not-a-sha",
      fetchImpl,
    });

    expect(published.created).toBe(false);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/acme/server/pulls/12/artifacts/MCP%20diff");
    expect(JSON.parse(String(init?.body))).not.toHaveProperty("commit_oid");
  });

  it("reports the accepted permissions when publishing is forbidden", async () => {
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValueOnce(
      new Response("Resource not accessible by integration", {
        status: 403,
        headers: { "X-Accepted-GitHub-Permissions": "pull_requests=write" },
      })
    );

    await expect(publishPullRequestArtifact({ ...options, fetchImpl })).rejects.toThrow(
      "GitHub API request failed (403): Resource not accessible by integration [accepted permissions: pull_requests=write]"
    );
  });
});

describe("buildSummaryCommentBody", () => {
  const links = {
    runUrl: "https://github.com/acme/server/actions/runs/123",
    prArtifactUrl: "https://github.com/acme/server/pull/12/artifacts/7",
    artifactUrl: "https://github.com/acme/server/actions/runs/123/artifacts/456",
  };
  const counts = (tools: number) => ({ tools, prompts: 1, resources: 0, resourceTemplates: 2 });

  it("summarizes changes with primitive counts and links to the full report", () => {
    const report = parseJsonReport(
      JSON.stringify({
        results: [
          {
            configName: "stdio | default",
            hasDifferences: true,
            diffs: { tools: "...", initialize: "..." },
            baseCounts: counts(10),
            branchCounts: counts(12),
          },
          { configName: "http", hasDifferences: false, diffs: {}, branchCounts: counts(12) },
          {
            configName: "broken",
            hasDifferences: true,
            diffs: { error: "boom" },
            error: "boom",
          },
        ],
      })
    );
    expect(report).not.toBeNull();

    const body = buildSummaryCommentBody(report!, links, "all-features");

    expect(body.split("\n")[0]).toBe("<!-- mcp-server-diff:all-features -->");
    expect(body).toContain("### 📋 MCP API changes in 1 of 3 configuration(s)");
    expect(body).toContain("❌ 1 configuration(s) failed to probe.");
    expect(body).toContain(
      "| stdio \\| default | ⚠️ Changed | 10 → 12 (+2) | 1 | 0 | 2 | `tools`, `initialize` |"
    );
    expect(body).toContain("| http | ✅ No changes | 12 | 1 | 0 | 2 | — |");
    expect(body).toContain("| broken | ❌ Error | — | — | — | — | — |");
    expect(body).toContain(`[Full report on this PR](${links.prArtifactUrl})`);
    expect(body).toContain(`[Download report](${links.artifactUrl})`);
  });

  it("stays small for very large reports", () => {
    const results = Array.from({ length: 500 }, (_, i) => ({
      configName: `config-${i}`,
      hasDifferences: true,
      diffs: Object.fromEntries(
        Array.from({ length: 40 }, (_, j) => [`tool-${j}`, "x".repeat(5000)])
      ),
    }));

    const body = buildSummaryCommentBody({ results }, links);

    expect(body.length).toBeLessThan(20_000);
    expect(body).toContain("_…and 450 more configuration(s) in the full report._");
    expect(body).toContain("+32 more");
  });

  it("escapes backslashes so a configuration name cannot break the table", () => {
    const body = buildSummaryCommentBody(
      { results: [{ configName: String.raw`a\|b`, hasDifferences: false, diffs: {} }] },
      links
    );

    expect(body).toContain(String.raw`| a\\\|b | ✅ No changes |`);
  });

  it("stays under GitHub's comment limit with long changed keys and names", () => {
    const results = Array.from({ length: 50 }, (_, i) => ({
      configName: `config-${i}-${"n".repeat(500)}`,
      hasDifferences: true,
      diffs: Object.fromEntries(
        Array.from({ length: 8 }, (_, j) => [`${j}-${"k".repeat(200)}`, "changed"])
      ),
    }));

    const body = buildSummaryCommentBody({ results }, links, "all-features");

    expect(body.length).toBeLessThanOrEqual(MAX_SUMMARY_COMMENT_CHARS);
    expect(body).toMatch(/_…and \d+ more configuration\(s\) in the full report\._/);
    expect(body.endsWith(`[Download report](${links.artifactUrl})`)).toBe(true);
  });

  it("rejects JSON that is not a diff report", () => {
    expect(parseJsonReport("not json")).toBeNull();
    expect(parseJsonReport(JSON.stringify({ results: [{ name: "x" }] }))).toBeNull();
    expect(
      parseJsonReport(
        JSON.stringify({ results: [{ configName: "x", hasDifferences: true, diffs: "bad" }] })
      )
    ).toBeNull();
  });
});

describe("trySummaryCommentBody", () => {
  const links = {
    runUrl: "https://github.com/acme/server/actions/runs/123",
    prArtifactUrl: "https://github.com/acme/server/pull/12/artifacts/7",
  };

  it("renders the summary from a valid JSON report", () => {
    const result = trySummaryCommentBody(
      () => JSON.stringify({ results: [{ configName: "a", hasDifferences: false, diffs: {} }] }),
      links
    );

    expect("body" in result && result.body).toContain("| a | ✅ No changes |");
  });

  it("returns a reason instead of throwing when the JSON cannot be read or rendered", () => {
    const unreadable = trySummaryCommentBody(() => {
      throw new Error("ENOENT: no such file");
    }, links);
    const malformed = trySummaryCommentBody(
      () => JSON.stringify({ results: [{ configName: "a", hasDifferences: true, diffs: "bad" }] }),
      links
    );
    const unrenderable = trySummaryCommentBody(
      () =>
        JSON.stringify({
          results: [
            {
              configName: "a",
              hasDifferences: true,
              diffs: {},
              baseProtocolVersion: 1,
              branchProtocolVersion: 2,
            },
          ],
        }),
      links
    );

    expect(unreadable).toEqual({ reason: expect.stringContaining("ENOENT") });
    expect(malformed).toEqual({ reason: expect.stringContaining("expected format") });
    expect(unrenderable).toEqual({ reason: expect.stringContaining("could not use") });
  });
});

describe("buildCommentBody with a pull request artifact", () => {
  it("links to the artifact when the full comment is used as a fallback", () => {
    const body = buildCommentBody("# MCP diff", {
      runUrl: "https://github.com/acme/server/actions/runs/123",
      prArtifactUrl: "https://github.com/acme/server/pull/12/artifacts/7",
    });

    expect(body).toContain(
      "[View the full report on the pull request](https://github.com/acme/server/pull/12/artifacts/7)"
    );
  });
});
