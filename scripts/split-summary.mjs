// Splits the Markdown diff report into job summary parts.
//
// GitHub drops any step summary over 1 MiB, so the report body (everything after
// its 4-line title block, which the job summary replaces) is split at line
// boundaries into parts of at most MAX_PART_BYTES. A line longer than that is
// split between characters, never inside a UTF-8 sequence. Writes part-N.md and
// a `count` file to PARTS_DIR.
//
// If the report needs more than MAX_PARTS parts, the last part ends with a note
// pointing to the artifact. At the default limits that is only for reports
// over about 5 MB.
import fs from "node:fs";
import path from "node:path";

const [reportPath] = process.argv.slice(2);
const maxBytes = Number(process.env.MAX_PART_BYTES || 900000);
const maxParts = Number(process.env.MAX_PARTS || 6);
const partsDir = process.env.PARTS_DIR;
if (!reportPath || !partsDir) {
  console.error("usage: PARTS_DIR=dir node split-summary.mjs <report.md>");
  process.exit(2);
}

const body = fs.readFileSync(reportPath, "utf8").split("\n").slice(4).join("\n");
const note = (n) =>
  `\n\n_Continued in the next job summary (part ${n + 1})._\n`;
const overflowNote =
  "\n\n_The rest of this report is too large for the job summary; download the report artifact for the full report._\n";
// Room for the notices plus closing/reopening a code fence at each boundary.
const FENCE_RESERVE = 1024;
const reserve = Buffer.byteLength(overflowNote) + FENCE_RESERVE;
const limit = maxBytes - reserve;

// Break into pieces of at most `limit` bytes: whole lines where possible.
const pieces = [];
for (const line of body.split(/(?<=\n)/)) {
  if (Buffer.byteLength(line) <= limit) {
    pieces.push(line);
    continue;
  }
  let chunk = [];
  let chunkBytes = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (chunkBytes + bytes > limit) {
      pieces.push(chunk.join(""));
      chunk = [];
      chunkBytes = 0;
    }
    chunk.push(ch);
    chunkBytes += bytes;
  }
  if (chunk.length) pieces.push(chunk.join(""));
}

const parts = [];
let current = "";
let currentBytes = 0;
for (const piece of pieces) {
  const bytes = Buffer.byteLength(piece);
  if (currentBytes + bytes > limit && current) {
    parts.push(current);
    current = "";
    currentBytes = 0;
  }
  current += piece;
  currentBytes += bytes;
}
if (current || parts.length === 0) parts.push(current);

// A boundary inside a fenced block (such as a ```diff) would leave the next
// part unformatted and swallow the notices, so close the fence at the end of
// each part and reopen it, with the same opening line, at the start of the next.
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
let openFence = null; // { line, char, size }
const fenced = parts.map((part) => {
  const reopen = openFence;
  for (const line of part.split("\n")) {
    const match = FENCE.exec(line.replace(/\r$/, ""));
    if (!match) continue;
    const [, delim, info] = match;
    if (!openFence) {
      if (delim[0] === "~" || !info.includes("`")) {
        openFence = { line: line.replace(/\r$/, ""), char: delim[0], size: delim.length };
      }
    } else if (delim[0] === openFence.char && delim.length >= openFence.size && !info.trim()) {
      openFence = null;
    }
  }
  const close = openFence;
  return {
    text: (reopen && reopen.line.length < FENCE_RESERVE / 2 ? reopen.line + "\n" : "") + part,
    close: close ? close.char.repeat(close.size) : null,
  };
});
const finish = ({ text, close }) =>
  close ? `${text}${text.endsWith("\n") ? "" : "\n"}${close}\n` : text;

let written = fenced;
if (fenced.length > maxParts) {
  written = fenced.slice(0, maxParts);
  written[maxParts - 1] = { text: finish(written[maxParts - 1]) + overflowNote, close: null };
}
written = written.map((part, i) =>
  i < written.length - 1 ? finish(part) + note(i + 1) : part.text
);

fs.mkdirSync(partsDir, { recursive: true });
written.forEach((part, i) => fs.writeFileSync(path.join(partsDir, `part-${i + 1}.md`), part));
fs.writeFileSync(path.join(partsDir, "count"), String(written.length));
