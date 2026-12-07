import { build } from "esbuild";
import { zipSync } from "fflate";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./dispatch.mjs", import.meta.url))],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  external: ["pg-native"],
  write: false,
});
const destination = new URL("../dist/", import.meta.url);
await mkdir(destination, { recursive: true });
// The Lambda module includes the AWS SDK, pg and application code from the main checkout.
const archive = zipSync({ "aws/dispatch.cjs": bundle.outputFiles[0].contents });
await writeFile(new URL("dispatch.zip", destination), archive);
console.log(`Packaged dist/dispatch.zip (${archive.length} bytes).`);
