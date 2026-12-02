// Builds both probe variants from one source tree and zips each with forward-slash entries.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const zipsDir = resolve(root, "dist-zips");
const external = [
  "@wealthfolio/addon-sdk", "@wealthfolio/addon-sdk/types", "@wealthfolio/addon-sdk/permissions",
  "react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime",
];

mkdirSync(zipsDir, { recursive: true });

for (const v of ["a", "b"]) {
  const outDir = resolve(root, `dist/${v}`);
  rmSync(outDir, { recursive: true, force: true });
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    plugins: [react()],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      __VARIANT__: JSON.stringify(v),
    },
    build: {
      target: ["chrome107", "edge107", "firefox104", "safari16"],
      lib: { entry: resolve(root, "src/addon.tsx"), fileName: () => "addon.js", formats: ["es"] },
      outDir,
      emptyOutDir: true,
      minify: true,
      sourcemap: false,
      rollupOptions: { external },
    },
  });

  const manifestText = readFileSync(resolve(root, `manifests/${v}.json`), "utf8");
  const manifest = JSON.parse(manifestText);
  const js = readFileSync(resolve(outDir, "addon.js"));
  const zip = zipSync({
    "manifest.json": strToU8(JSON.stringify(manifest, null, 2) + "\n"),
    "dist/addon.js": new Uint8Array(js),
  });
  const file = resolve(zipsDir, `${manifest.id}.zip`);
  writeFileSync(file, zip);

  const names = Object.keys(unzipSync(zip));
  if (names.some((n) => n.includes("\\"))) throw new Error("backslash in zip entry");
  console.log(`${manifest.id}.zip (${zip.length} bytes): ${names.join(", ")}`);
}
