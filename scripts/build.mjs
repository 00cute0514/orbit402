import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";
await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["web/app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  outfile: "dist/app.js",
  legalComments: "inline",
});
for (const [name, path] of Object.entries({
  "index.html": "web/index.html",
  "style.css": "web/style.css",
  "manrope.woff2":
    "node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2",
  "plex.woff2":
    "node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
}))
  await copyFile(path, "dist/" + name);
