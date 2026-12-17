import { expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

it("lists every supported method, PATCH included", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "mocks-to-msw-"));
  try {
    await mkdir(path.join(folder, "api/client"), { recursive: true });
    for (const name of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      await writeFile(path.join(folder, `api/client/${name}.json`), "{}");
    }
    const output = path.join(folder, "mocks.ts");
    const { exitCode } = Bun.spawnSync([
      process.execPath,
      path.join(import.meta.dir, "generate-mocks.ts"),
      `--folder=${path.join(folder, "api")}`,
      `--output=${output}`,
    ]);

    expect(exitCode).toBe(0);
    const keys = [...((await readFile(output, "utf8")).match(/'\/client\/[A-Z]+'/g) ?? [])];
    expect(keys.sort()).toEqual(["DELETE", "GET", "PATCH", "POST", "PUT"].map((method) => `'/client/${method}'`));
  } finally {
    await rm(folder, { recursive: true });
  }
});
