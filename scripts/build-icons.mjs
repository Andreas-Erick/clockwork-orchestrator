// Rasterizes assets/brand/*.svg into the Windows .ico, tray PNGs, web favicons and the social card.
// devDependencies: @resvg/resvg-js (MPL-2.0, build time only), png-to-ico (MIT).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";

const BRAND = path.resolve("assets/brand");
const OUT = path.join(BRAND, "dist");
const WEB_PUBLIC = path.resolve("packages/web/public");

async function renderPng(svgFile, size) {
  const svg = await readFile(path.join(BRAND, svgFile), "utf8");
  return new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = await Promise.all(icoSizes.map((s) => renderPng(s <= 24 ? "icon-micro-16.svg" : "icon-windows-taskbar.svg", s)));
  await writeFile(path.join(OUT, "app.ico"), await pngToIco(frames));
  await writeFile(path.join(OUT, "tray-16.png"), await renderPng("icon-micro-16.svg", 16));
  await writeFile(path.join(OUT, "tray-32.png"), await renderPng("icon-micro-16.svg", 32));
  await writeFile(path.join(OUT, "icon-256.png"), await renderPng("icon-windows-taskbar.svg", 256));
  await writeFile(path.join(OUT, "social-preview-1280x640.png"), await renderPng("github-social-preview-1280x640.svg", 1280));
  await writeFile(path.join(WEB_PUBLIC, "favicon-32.png"), await renderPng("icon-micro-16.svg", 32));
  await writeFile(path.join(WEB_PUBLIC, "apple-touch-icon.png"), await renderPng("icon-master-1024.svg", 180));
  process.stderr.write(`Icons written to ${path.relative(process.cwd(), OUT)} and ${path.relative(process.cwd(), WEB_PUBLIC)}\n`);
}

main().catch((err) => {
  process.stderr.write(`build-icons failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
