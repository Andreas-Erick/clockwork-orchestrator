// Bundles the Electron main/preload scripts and the Node server into dist/.
import { build } from "esbuild";

const common = { bundle: true, platform: "node", target: "node24", sourcemap: "linked", logLevel: "warning" };

await Promise.all([
  build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs", format: "cjs", external: ["electron"] }),
  build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", format: "cjs", external: ["electron"] }),
  build({
    ...common,
    entryPoints: ["../../packages/server/src/main.ts"],
    outfile: "dist/server.mjs",
    format: "esm",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  }),
]);
process.stderr.write("desktop bundles written to apps/desktop/dist\n");
