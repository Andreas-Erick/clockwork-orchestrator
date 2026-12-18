/**
 * Builds a small, valid PDF in memory: one page per entry, each line drawn as text, or an empty page (no text
 * layer, like a scan) for null. Offsets in the xref table are computed, so pdf.js parses it without repairs.
 */
/** Text at fixed x positions on one line, as a table row is drawn. */
export type PdfLine = string | readonly { readonly x: number; readonly text: string }[];

export function makePdf(pages: readonly (readonly PdfLine[] | null)[], opts: { title?: string } = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) - 1 + 1; // 1-based object number
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const info = opts.title ? add(`<< /Title (${esc(opts.title)}) >>`) : null;
  const kids: number[] = [];
  for (const lines of pages) {
    const ops = lines ? ["BT", "/F1 12 Tf", "14 TL", "72 720 Td", ...lines.map((l) => (typeof l === "string" ? `(${esc(l)}) Tj T*` : `${l.map((c, i) => `${c.x - (l[i - 1]?.x ?? 0)} 0 Td (${esc(c.text)}) Tj`).join(" ")} ${-(l.at(-1)?.x ?? 0)} 0 Td T*`)), "ET"].join("\n") : "";
    const content = add(`<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${info ? ` /Info ${info} 0 R` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
