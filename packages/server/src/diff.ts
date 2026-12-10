/** Minimal line diff (LCS) for approval previews; falls back to a whole-file view for very large inputs. */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

export function lineDiff(before: string, after: string): { diff: string; added: number; removed: number } {
  const a = before === "" ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const b = after.replace(/\r\n/g, "\n").split("\n");
  if (a.length * b.length > MAX_CELLS) {
    return { diff: [...a.map((l) => `- ${l}`), ...b.map((l) => `+ ${l}`)].join("\n"), added: b.length, removed: a.length };
  }
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const ops: { op: " " | "-" | "+"; line: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (ops.push({ op: " ", line: a[i]! }), i++, j++);
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) ops.push({ op: "-", line: a[i++]! });
    else ops.push({ op: "+", line: b[j++]! });
  }
  while (i < n) ops.push({ op: "-", line: a[i++]! });
  while (j < m) ops.push({ op: "+", line: b[j++]! });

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
