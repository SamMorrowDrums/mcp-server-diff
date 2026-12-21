import { COMMENT_MARKER, commentMarker } from "./comment-api.js";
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
  configMissing?: { side: "branch" | "base"; error: string };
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

const MAX_ROWS = 50;
const MAX_CHANGED_KEYS = 8;
/** Longest text kept in one table cell or inline value. */
const MAX_CELL_CHARS = 200;
/** Overall budget, well under GitHub's 65,536-character comment limit. */
export const MAX_SUMMARY_COMMENT_CHARS = 60_000;
const MARKER_KEYS = new Set(["error", "config-missing"]);
const PRIMITIVES: Array<[keyof PrimitiveCounts, string]> = [
  ["tools", "Tools"],
  ["prompts", "Prompts"],
  ["resources", "Resources"],
  ["resourceTemplates", "Templates"],
];

/** Parses the JSON report, returning null if it does not have the expected shape. */
export function parseJsonReport(text: string): JsonReport | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const results = (value as { results?: unknown }).results;
  if (!Array.isArray(results)) return null;
  const isPlainObject = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  const valid = results.every(
    (r) =>
      isPlainObject(r) &&
      typeof (r as JsonResult).configName === "string" &&
      typeof (r as JsonResult).hasDifferences === "boolean" &&
      ((r as JsonResult).diffs === undefined || isPlainObject((r as JsonResult).diffs))
  );
  return valid ? (value as JsonReport) : null;
}

type Status = "passing" | "changed" | "missing" | "error";

function statusOf(result: JsonResult): Status {
  const diffs = result.diffs ?? {};
  if (result.configMissing || "config-missing" in diffs) return "missing";
  if (result.error || "error" in diffs) return "error";
  return result.hasDifferences ? "changed" : "passing";
}

function cell(text: string): string {
  const flat = text.replace(/[\r\n]+/g, " ");
  const short = flat.length > MAX_CELL_CHARS ? `${flat.slice(0, MAX_CELL_CHARS - 1)}…` : flat;
  return short.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/`/g, "'");
}

function countCell(base?: number, branch?: number): string {
  if (typeof base === "number" && typeof branch === "number") {
    if (base === branch) return String(branch);
    const delta = branch - base;
    return `${base} → ${branch} (${delta > 0 ? "+" : ""}${delta})`;
  }
  if (typeof branch === "number") return String(branch);
  if (typeof base === "number") return String(base);
  return "—";
}

function statusCell(result: JsonResult, status: Status): string {
  switch (status) {
    case "passing":
      return "✅ No changes";
    case "changed":
      return "⚠️ Changed";
    case "missing":
      return result.configMissing?.side === "branch"
        ? "🚫 Missing on branch"
        : "🚫 Missing on base";
    case "error":
      return "❌ Error";
  }
}

function changedCell(result: JsonResult): string {
  const keys = Object.keys(result.diffs ?? {}).filter((key) => !MARKER_KEYS.has(key));
  if (keys.length === 0) return "—";
  const shown = keys.slice(0, MAX_CHANGED_KEYS).map((key) => `\`${cell(key)}\``);
  const more = keys.length - shown.length;
  return more > 0 ? `${shown.join(", ")} +${more} more` : shown.join(", ");
}

/**
 * Builds a short sticky comment for when the full report is published as a pull
 * request artifact: a headline, one row per configuration with primitive counts,
 * and links to the full report. Its size is bounded, so it never needs truncating.
 */
export function buildSummaryCommentBody(
  report: JsonReport,
  links: SummaryLinks,
  commentKey?: string
): string {
  const marker = commentMarker(commentKey);
  const lines = [marker, ""];
  if (marker !== COMMENT_MARKER) {
    lines.push(`**MCP server diff: \`${commentKey?.trim()}\`**`, "");
  }

  const statuses = report.results.map(statusOf);
  const total = report.results.length;
  const count = (status: Status) => statuses.filter((s) => s === status).length;
  const changed = count("changed") + count("missing");
  const errored = count("error");

  if (changed === 0 && errored === 0) {
    lines.push(`### ✅ No MCP API changes in ${total} configuration(s)`);
  } else if (changed > 0) {
    lines.push(`### 📋 MCP API changes in ${changed} of ${total} configuration(s)`);
  } else {
    lines.push(`### ❌ MCP diff could not compare ${errored} of ${total} configuration(s)`);
  }
  if (changed > 0 && errored > 0) {
    lines.push("", `❌ ${errored} configuration(s) failed to probe.`);
  }
  lines.push("");

  let rows: string[] = [];
  if (total > 0) {
    lines.push(
      `| Configuration | Result | ${PRIMITIVES.map(([, label]) => label).join(" | ")} | Changed |`,
      `|---|---|${PRIMITIVES.map(() => "---:").join("|")}|---|`
    );
    rows = report.results.slice(0, MAX_ROWS).map((result, index) => {
      const counts = PRIMITIVES.map(([key]) =>
        countCell(result.baseCounts?.[key], result.branchCounts?.[key])
      );
      return `| ${cell(result.configName)} | ${statusCell(result, statuses[index])} | ${counts.join(" | ")} | ${changedCell(result)} |`;
    });
  }

  const tail: string[] = [];
  const drift = report.results.filter(
    (r) =>
      r.baseProtocolVersion &&
      r.branchProtocolVersion &&
      r.baseProtocolVersion !== r.branchProtocolVersion
  );
  if (drift.length > 0) {
    const first = drift[0];
    tail.push(
      `ℹ️ MCP protocol version changed in ${drift.length} configuration(s) ` +
        `(e.g. \`${cell(first.baseProtocolVersion ?? "")}\` → \`${cell(first.branchProtocolVersion ?? "")}\`); protocol plumbing is normalized away.`,
      ""
    );
  }

  const fullReport = [
    `[Full report on this PR](${links.prArtifactUrl})`,
    `[Actions run and job summary](${links.runUrl})`,
  ];
  if (links.artifactUrl) fullReport.push(`[Download report](${links.artifactUrl})`);
  tail.push(fullReport.join(" · "));

  // Add as many rows as fit the overall budget, keeping the links at the end.
  const moreLine = (n: number) => `_…and ${n} more configuration(s) in the full report._`;
  const reserve = moreLine(total).length + 4;
  let size = [...lines, ...tail].join("\n").length + reserve;
  let shown = 0;
  for (const row of rows) {
    if (size + row.length + 1 > MAX_SUMMARY_COMMENT_CHARS) break;
    lines.push(row);
    size += row.length + 1;
    shown++;
  }
  if (total > 0) {
    if (total > shown) lines.push("", moreLine(total - shown));
    lines.push("");
  }
  return [...lines, ...tail].join("\n");
}

/**
 * Loads the JSON report and renders the summary comment. Returns the reason
 * instead of throwing, so callers can fall back to the full Markdown comment.
 */
export function trySummaryCommentBody(
  loadJson: () => string,
  links: SummaryLinks,
  commentKey?: string
): { body: string } | { reason: string } {
  try {
    const report = parseJsonReport(loadJson());
    if (!report) return { reason: "the JSON report is not in the expected format" };
    return { body: buildSummaryCommentBody(report, links, commentKey) };
  } catch (error) {
    return { reason: `could not use the JSON report: ${error}` };
  }
}
