export declare const COMMENT_MARKER = "<!-- mcp-server-diff -->";
/**
 * Returns the hidden marker that identifies a sticky comment. Each key gets its
 * own marker, so several diffs on one PR keep separate comments.
 */
export declare function commentMarker(commentKey?: string): string;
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
}
export declare function buildCommentBody(report: string, links: CommentLinks, commentKey?: string): string;
export declare function upsertPullRequestComment(options: PullRequestCommentOptions): Promise<void>;
