/**
 * Minimal line diff (LCS) for approval previews. Shared leading and trailing lines are matched first, so the
 * quadratic LCS only runs on the changed middle: a one-line edit in a 50,000-line file stays cheap and shows
 * just that line. Only a middle section that is itself huge falls back to a remove-all/add-all view.
 */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

type Op = { op: " " | "-" | "+"; line: string };

function lcsOps(a: readonly string[], b: readonly string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_CELLS) return [...a.map((line): Op => ({ op: "-", line })), ...b.map((line): Op => ({ op: "+", line }))];
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (ops.push({ op: " ", line: a[i]! }), i++, j++);
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) ops.push({ op: "-", line: a[i++]! });
    else ops.push({ op: "+", line: b[j++]! });
  }
  while (i < n) ops.push({ op: "-", line: a[i++]! });
  while (j < m) ops.push({ op: "+", line: b[j++]! });
  return ops;
}

export function lineDiff(before: string, after: string): { diff: string; added: number; removed: number } {
  const a = before === "" ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) (endA--, endB--);

  const ops: Op[] = [
    ...a.slice(0, start).map((line): Op => ({ op: " ", line })),
    ...lcsOps(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((line): Op => ({ op: " ", line })),
  ];

  const keep = new Set<number>();
  ops.forEach((o, k) => {
    if (o.op === " ") return;
    for (let c = Math.max(0, k - CONTEXT); c <= Math.min(ops.length - 1, k + CONTEXT); c++) keep.add(c);
  });
  const lines: string[] = [];
  let last = -1;
  for (const k of [...keep].sort((x, y) => x - y)) {
    if (last >= 0 && k > last + 1) lines.push("…");
    lines.push(`${ops[k]!.op} ${ops[k]!.line}`);
    last = k;
  }
  return { diff: lines.join("\n"), added: ops.filter((o) => o.op === "+").length, removed: ops.filter((o) => o.op === "-").length };
}
