// Builds dist/addon.js with the vite API (equity-core bundled, host deps external) and zips
// manifest.json + dist/addon.js with forward-slash entries into dist-zips/equity-comp.zip.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "dist");
const zipsDir = resolve(root, "dist-zips");
// Same set as the official addons' vite.config.ts (hostProvidedDependencies), plus the SDK subpaths already used.
const external = [
  "@tanstack/react-query",
  "@wealthfolio/addon-sdk", "@wealthfolio/addon-sdk/types", "@wealthfolio/addon-sdk/permissions",
  "@wealthfolio/ui", "@wealthfolio/ui/chart",
  "date-fns", "lucide-react", "recharts",
  "react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime",
];

rmSync(outDir, { recursive: true, force: true });
mkdirSync(zipsDir, { recursive: true });

await build({
  root,
  configFile: false,
  logLevel: "warn",
  plugins: [react()],
  // equity-core is bundled from source (never externalized).
  resolve: { alias: { "equity-core": resolve(root, "../equity-core/src/index.ts") } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8"));
const js = readFileSync(resolve(outDir, "addon.js"));
if (/from\s*["']equity-core["']|import\(["']equity-core/.test(js.toString("utf8"))) throw new Error("equity-core was externalized");
const zip = zipSync({
  "manifest.json": strToU8(JSON.stringify(manifest, null, 2) + "\n"),
  "dist/addon.js": new Uint8Array(js),
});
const file = resolve(zipsDir, `${manifest.id}.zip`);
writeFileSync(file, zip);

// Listing check: forward slashes only, and exactly the expected entries.
const names = Object.keys(unzipSync(zip)).sort();
if (names.some((n) => n.includes("\\"))) throw new Error("backslash in zip entry");
if (names.join(",") !== "dist/addon.js,manifest.json") throw new Error(`unexpected zip entries: ${names.join(", ")}`);
console.log(`${manifest.id}.zip (${zip.length} bytes): ${names.join(", ")}`);
