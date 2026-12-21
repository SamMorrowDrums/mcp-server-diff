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
    prArtifactUrl?: string;
}
export declare function buildCommentBody(report: string, links: CommentLinks, commentKey?: string): string;
export declare function upsertPullRequestComment(options: PullRequestCommentOptions): Promise<void>;
/** REST API version for the pull request artifacts preview endpoints. */
export declare const PR_ARTIFACTS_API_VERSION = "2026-03-10";
/**
 * Returns a pull request artifact name the API accepts: it must start with a
 * letter or number, end with a letter, number or combining mark, and contain
 * only letters, numbers, combining marks, spaces, periods, hyphens and
 * underscores (up to 231 characters). Names made up only of digits are read as
 * artifact numbers, so they get a prefix.
 */
export declare function prArtifactName(name?: string, commentKey?: string): string;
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
export declare function publishPullRequestArtifact(options: PullRequestArtifactOptions): Promise<PublishedPullRequestArtifact>;
