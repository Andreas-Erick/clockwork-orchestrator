// Downscales the 3D office textures (GLB-embedded maps and tiling PNGs) to at most 1024 px.
// Run with Electron, which provides nativeImage for decoding and resizing: npm run office-assets
//
// Why: the 2048² maps covered only a few hundred on-screen pixels, but cost ~22 MB of VRAM each with mips
// (12 maps ≈ 265 MB) on a GPU shared with the local LLM. At 1024² that drops to ~66 MB, with no visible loss at office scale.
//
// Source of truth: assets/office-src/full-res/ (the original 2K exports, kept out of the published repository).
// The first run copies the current public
// files there, so the step is repeatable and lossless to undo: copy full-res back to restore.
const path = require("node:path");
const fs = require("node:fs");
const { app, nativeImage } = require("electron");

const MAX_PX = 1024;
const repo = path.resolve(__dirname, "..");
const pub = path.join(repo, "packages", "web", "public", "office");
const fullRes = path.join(repo, "assets", "office-src", "full-res");
const GLBS = ["agent_desk.glb", "clockwork_agent.glb", "orchestrator_server_core.glb"];
const PNGS = ["floor_walnut_brass.png", "wall_acoustic_bronze.png", "divider_etched_glass.png"];
/** Hall furnishings generated with Higgsfield (sources in assets/office-src/decor/). Opaque art ships as JPEG. */
const decor = path.join(repo, "assets", "office-src", "decor");
const DECOR = [
  ...["escapement-blueprint", "harbour-dusk", "orrery", "pocket-watch", "gear-patent", "clocktower-nocturne", "brass-abstraction", "clockwork-isles"].map((id) => ({
    src: path.join(decor, `art_${id}.png`),
    dest: path.join(pub, "textures", "art", `${id}.jpg`),
  })),
  { src: path.join(decor, "raw_carpet_runner.png"), dest: path.join(pub, "textures", "carpet_runner.jpg") },
  { src: path.join(decor, "raw_grandfather_clock.glb"), dest: path.join(pub, "models", "grandfather_clock.glb") },
  { src: path.join(decor, "raw_gilt_frame.glb"), dest: path.join(pub, "models", "gilt_frame.glb") },
  // Second furnishing pass: fixtures, furniture and architecture. Small props get 512 px maps (they cover a
  // few dozen screen pixels); the window view and wainscot ship as JPEG, the wainscot trimmed to its panels.
  { src: path.join(decor, "raw_chandelier.glb"), dest: path.join(pub, "models", "chandelier.glb") },
  { src: path.join(decor, "raw_sconce.glb"), dest: path.join(pub, "models", "sconce.glb"), maxPx: 512 },
  { src: path.join(decor, "raw_bookcase.glb"), dest: path.join(pub, "models", "bookcase.glb") },
  { src: path.join(decor, "raw_potted_palm.glb"), dest: path.join(pub, "models", "potted_palm.glb") },
  { src: path.join(decor, "raw_globe.glb"), dest: path.join(pub, "models", "floor_globe.glb") },
  { src: path.join(decor, "raw_card_catalog.glb"), dest: path.join(pub, "models", "card_catalog.glb") },
  { src: path.join(decor, "raw_desk_set.glb"), dest: path.join(pub, "models", "desk_set.glb"), maxPx: 512 },
  { src: path.join(decor, "raw_door.glb"), dest: path.join(pub, "models", "double_door.glb") },
  { src: path.join(decor, "raw_window_view.png"), dest: path.join(pub, "textures", "window_view.jpg") },
  { src: path.join(decor, "raw_wainscot.png"), dest: path.join(pub, "textures", "wainscot.jpg"), trim: true },
];

/**
 * Crops away a flat studio-background margin: the bounding box of pixels that differ from the corner colour by
 * more than `tolerance` in any channel (generated textures sometimes come with a grey border).
 */
function trimBorder(img, tolerance = 28) {
  const { width, height } = img.getSize();
  const px = img.toBitmap(); // BGRA
  const at = (x, y) => (y * width + x) * 4;
  const c0 = at(2, 2);
  const bg = [px[c0], px[c0 + 1], px[c0 + 2]];
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = at(x, y);
      if (Math.abs(px[i] - bg[0]) > tolerance || Math.abs(px[i + 1] - bg[1]) > tolerance || Math.abs(px[i + 2] - bg[2]) > tolerance) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return img;
  const inset = 4; // step past the soft edge of the panelling
  return img.crop({ x: minX + inset, y: minY + inset, width: maxX - minX - inset * 2, height: maxY - minY - inset * 2 });
}

/** Resizes encoded image bytes so the longer side is at most MAX_PX; re-encodes in the same format. */
function downscale(bytes, mimeType, outType = mimeType, maxPx = MAX_PX, trim = false) {
  let img = nativeImage.createFromBuffer(bytes);
  if (img.isEmpty()) throw new Error(`could not decode ${mimeType} image`);
  if (trim) img = trimBorder(img);
  const { width, height } = img.getSize();
  const scale = Math.min(1, maxPx / Math.max(width, height));
  if (scale === 1 && outType === mimeType && !trim) return { bytes, from: `${width}x${height}`, to: `${width}x${height}` };
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  const small = img.resize({ width: w, height: h, quality: "best" });
  return { bytes: outType === "image/jpeg" ? small.toJPEG(88) : small.toPNG(), from: `${width}x${height}`, to: `${w}x${h}` };
}

const pad4 = (n) => (n + 3) & ~3;

/** Rewrites a GLB with its embedded images downscaled; geometry and animation bytes are copied untouched. */
function downscaleGlb(input, maxPx = MAX_PX) {
  if (input.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB");
  const jsonLen = input.readUInt32LE(12);
  const json = JSON.parse(input.subarray(20, 20 + jsonLen).toString("utf8"));
  const binHeader = 20 + jsonLen;
  const binLen = input.readUInt32LE(binHeader);
  const bin = input.subarray(binHeader + 8, binHeader + 8 + binLen);

  const imageViews = new Map((json.images ?? []).filter((im) => im.bufferView !== undefined).map((im) => [im.bufferView, im.mimeType]));
  const parts = [];
  let offset = 0;
  const log = [];
  json.bufferViews.forEach((view, i) => {
    let bytes = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    if (imageViews.has(i)) {
      const r = downscale(bytes, imageViews.get(i), imageViews.get(i), maxPx);
      log.push(`${imageViews.get(i)} ${r.from}->${r.to}`);
      bytes = r.bytes;
    }
    const aligned = pad4(offset);
    if (aligned > offset) parts.push(Buffer.alloc(aligned - offset));
    view.byteOffset = aligned;
    view.byteLength = bytes.length;
    view.buffer = 0;
    parts.push(Buffer.from(bytes));
    offset = aligned + bytes.length;
  });
  const binOut = Buffer.concat([...parts, Buffer.alloc(pad4(offset) - offset)]);
  json.buffers = [{ byteLength: offset }];

  let jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
  jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(pad4(jsonBuf.length) - jsonBuf.length, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binOut.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonBuf.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(binOut.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return { glb: Buffer.concat([header, jsonHead, jsonBuf, binHead, binOut]), log };
}

app.whenReady().then(() => {
  // The 2K/raw sources (assets/office-src/) are not part of the published repository; the app-ready copies in
  // packages/web/public/office/ are. Without the sources there is nothing to rebuild.
  if (!fs.existsSync(path.join(repo, "assets", "office-src"))) {
    process.stdout.write("assets/office-src/ is not present (source assets are not distributed). The shipped textures in packages/web/public/office/ are already optimized; nothing to do.\n");
    app.exit(0);
    return;
  }
  try {
    fs.mkdirSync(fullRes, { recursive: true });
    const jobs = [...GLBS.map((f) => ["models", f]), ...PNGS.map((f) => ["textures", f])];
    for (const [dir, file] of jobs) {
      const target = path.join(pub, dir, file);
      const source = path.join(fullRes, file);
      if (!fs.existsSync(source)) fs.copyFileSync(target, source); // first run: keep the 2K original
      const original = fs.readFileSync(source);
      let out;
      let detail;
      if (file.endsWith(".glb")) {
        const r = downscaleGlb(original);
        out = r.glb;
        detail = r.log.join(", ");
      } else {
        const r = downscale(original, "image/png");
        out = r.bytes;
        detail = `${r.from}->${r.to}`;
      }
      fs.writeFileSync(target, out);
      process.stdout.write(`${file}: ${(original.length / 1e6).toFixed(1)} MB -> ${(out.length / 1e6).toFixed(1)} MB (${detail})\n`);
    }
    for (const job of DECOR) {
      if (!fs.existsSync(job.src)) {
        process.stdout.write(`skip (no source yet): ${path.relative(repo, job.src)}\n`);
        continue;
      }
      fs.mkdirSync(path.dirname(job.dest), { recursive: true });
      const original = fs.readFileSync(job.src);
      let out;
      let detail;
      if (job.src.endsWith(".glb")) {
        const r = downscaleGlb(original, job.maxPx);
        out = r.glb;
        detail = r.log.join(", ");
      } else {
        const r = downscale(original, "image/png", job.dest.endsWith(".jpg") ? "image/jpeg" : "image/png", job.maxPx, job.trim);
        out = r.bytes;
        detail = `${r.from}->${r.to}`;
      }
      fs.writeFileSync(job.dest, out);
      process.stdout.write(`${path.basename(job.dest)}: ${(original.length / 1e6).toFixed(1)} MB -> ${(out.length / 1e6).toFixed(1)} MB (${detail})\n`);
    }
    app.exit(0);
  } catch (err) {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
    app.exit(1);
  }
});
