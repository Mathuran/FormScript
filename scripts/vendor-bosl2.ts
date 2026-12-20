import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Copies one tagged BOSL2 release into containers/kernel/libraries/BOSL2, the single copy both
 * compilers use: the kernel image copies the folder in, and scripts/openscad-libraries-plugin.ts
 * bundles it for the browser. Usage: pnpm vendor:bosl2 v2.0.793
 *
 * Only the library's .scad files and its license are kept, not its tests, examples or docs.
 * A new BOSL2 can change how models build, so bump the tag deliberately.
 */
const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) {
  process.stderr.write("Usage: pnpm vendor:bosl2 <tag>, such as v2.0.793\n");
  process.exit(1);
}

const target = "containers/kernel/libraries/BOSL2";
const checkout = await mkdtemp(join(tmpdir(), "bosl2-"));
try {
  execFileSync(
    "git",
    [
      "clone",
      "--quiet",
      "--depth=1",
      `--branch=${tag}`,
      "https://github.com/BelfrySCAD/BOSL2.git",
      checkout,
    ],
    { stdio: "inherit" },
  );
  await rm(target, { recursive: true, force: true });
  const names = (await readdir(checkout)).filter((name) => name.endsWith(".scad"));
  for (const name of [...names, "LICENSE"]) {
    await cp(join(checkout, name), join(target, name));
  }
  process.stdout.write(`Vendored BOSL2 ${tag}: ${names.length} files in ${target}.\n`);
} finally {
  await rm(checkout, { recursive: true, force: true });
}
