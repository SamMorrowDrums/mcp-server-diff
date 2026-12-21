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
/** Parses the JSON report, returning null if it does not have the expected shape. */
export declare function parseJsonReport(text: string): JsonReport | null;
/**
 * Builds a short sticky comment for when the full report is published as a pull
 * request artifact: a headline, one row per configuration with primitive counts,
 * and links to the full report. Its size is bounded, so it never needs truncating.
 */
export declare function buildSummaryCommentBody(report: JsonReport, links: SummaryLinks, commentKey?: string): string;
export {};
