import { execFileSync } from "node:child_process";

// The top-level Wrangler configuration is the submitted site and its database, so commands that
// change them run only from main. Everything else goes to the beta (`pnpm deploy:beta`).
const branch = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
if (branch !== "main") {
  process.stderr.write(
    `This changes the submitted site, so it runs only from main (you are on ${branch || "a detached commit"}).\nUse pnpm deploy:beta to deploy the beta.\n`,
  );
  process.exit(1);
}
