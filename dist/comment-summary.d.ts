import type { PrimitiveCounts } from "./types.js";
/** One configuration from `mcp-diff-report.json`, where `diffs` is a plain object. */
interface JsonResult {
    configName: string;
    hasDifferences: boolean;
    diffs?: Record<string, string>;
    branchCounts?: Partial<PrimitiveCounts>;
    baseCounts?: Partial<PrimitiveCounts>;
    branchProtocolVersion?: string;
    baseProtocolVersion?: string;
    error?: string;
    configMissing?: {
        side: "branch" | "base";
        error: string;
    };
}
export interface JsonReport {
    currentBranch?: string;
    compareRef?: string;
    results: JsonResult[];
}
export interface SummaryLinks {
    runUrl: string;
    prArtifactUrl: string;
    artifactUrl?: string;
}
/** Overall budget, well under GitHub's 65,536-character comment limit. */
export declare const MAX_SUMMARY_COMMENT_CHARS = 60000;
/** Parses the JSON report, returning null if it does not have the expected shape. */
export declare function parseJsonReport(text: string): JsonReport | null;
/**
 * Builds a short sticky comment for when the full report is published as a pull
 * request artifact: a headline, one row per configuration with primitive counts,
 * and links to the full report. Its size is bounded, so it never needs truncating.
 */
export declare function buildSummaryCommentBody(report: JsonReport, links: SummaryLinks, commentKey?: string): string;
/**
 * Loads the JSON report and renders the summary comment. Returns the reason
 * instead of throwing, so callers can fall back to the full Markdown comment.
 */
export declare function trySummaryCommentBody(loadJson: () => string, links: SummaryLinks, commentKey?: string): {
    body: string;
} | {
    reason: string;
};
export {};
