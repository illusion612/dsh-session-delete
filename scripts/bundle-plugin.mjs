import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "dist"), { recursive: true });

await build({
  entryPoints: [join(root, "src", "index.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: join(root, "dist", "index.mjs"),
  legalComments: "none",
  logLevel: "info",
});

const clientSrc = join(root, "src", "client.js");
const clientOut = join(root, "client.js");
if (!existsSync(clientSrc)) {
  console.error("missing " + clientSrc);
  process.exit(1);
}
copyFileSync(clientSrc, clientOut);
console.log("bundled dist/index.mjs + client.js");
