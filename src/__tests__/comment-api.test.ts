import { jest } from "@jest/globals";
import {
  buildCommentBody,
  COMMENT_MARKER,
  commentMarker,
  upsertPullRequestComment,
} from "../comment-api.js";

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
