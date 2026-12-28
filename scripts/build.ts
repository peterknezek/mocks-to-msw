import { rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

for (const format of ["esm", "cjs"] as const) {
  await Bun.build({
    entrypoints: ["src/index.ts", "src/generate-mocks.ts"],
    outdir: "dist",
    target: "node",
    format,
    packages: "external",
    // type checks the sources, then writes .d.ts next to the ESM and .d.cts next to the CJS
    dts: true,
    naming: format === "cjs" ? "[dir]/[name].cjs" : "[dir]/[name].js",
  });
}
