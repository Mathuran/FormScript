/** Above this many line pairs, a diff would take too long in a Worker, so only a summary is given. */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

type Op = { kind: "same" | "add" | "remove"; line: string };

/** The longest-common-subsequence edit script between two lists of lines. */
function editScript(a: Array<string>, b: Array<string>): Array<Op> {
  const n = a.length;
  const m = b.length;
  // lengths[i * (m + 1) + j] = LCS length of a[i..] and b[j..].
  const lengths = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => lengths[i * (m + 1) + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * (m + 1) + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const ops: Array<Op> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "same", line: a[i] ?? "" });
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      ops.push({ kind: "remove", line: a[i++] ?? "" });
    } else {
      ops.push({ kind: "add", line: b[j++] ?? "" });
    }
  }
  while (i < n) ops.push({ kind: "remove", line: a[i++] ?? "" });
  while (j < m) ops.push({ kind: "add", line: b[j++] ?? "" });
  return ops;
}

/** A unified diff of one file, or an empty string when nothing changed. */
export function unifiedDiff(path: string, before: string | undefined, after: string | undefined) {
  if (before === after) return "";
  const a = before === undefined ? [] : before.split("\n");
  const b = after === undefined ? [] : after.split("\n");
  const header = `--- ${before === undefined ? "/dev/null" : `a/${path}`}\n+++ ${after === undefined ? "/dev/null" : `b/${path}`}\n`;
  if ((a.length + 1) * (b.length + 1) > MAX_CELLS) {
    return `${header}@@ ${a.length} lines changed to ${b.length} lines (too large to diff) @@\n`;
  }

  const ops = editScript(a, b);
  const lines: Array<string> = [];
  let oldLine = 1;
  let newLine = 1;
  let index = 0;
  while (index < ops.length) {
    // Find the next change, then print it with CONTEXT lines either side.
    while (index < ops.length && ops[index]?.kind === "same") {
      index++;
      oldLine++;
      newLine++;
    }
    if (index >= ops.length) break;
    const start = Math.max(index - CONTEXT, 0);
    let end = index;
    let quiet = 0;
    while (end < ops.length && quiet <= CONTEXT * 2) {
      quiet = ops[end]?.kind === "same" ? quiet + 1 : 0;
      end++;
    }
    end = Math.min(end - Math.max(quiet - CONTEXT, 0), ops.length);
    const lead = index - start;
    const hunk = ops.slice(start, end);
    const oldCount = hunk.filter((op) => op.kind !== "add").length;
    const newCount = hunk.filter((op) => op.kind !== "remove").length;
    lines.push(`@@ -${oldLine - lead},${oldCount} +${newLine - lead},${newCount} @@`);
    for (const op of hunk) {
      lines.push(`${op.kind === "same" ? " " : op.kind === "add" ? "+" : "-"}${op.line}`);
    }
    for (const op of ops.slice(index, end)) {
      if (op.kind !== "add") oldLine++;
      if (op.kind !== "remove") newLine++;
    }
    index = end;
  }
  return `${header}${lines.join("\n")}\n`;
}
