/**
 * Makes sure the local database has a test account, so test sessions can sign in without
 * registering each time. It signs up through the running dev server like any other user, and
 * the password is generated on first run and kept in a gitignored file.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// Fixed on purpose: this must never create an account on a deployed app.
const BASE_URL = "http://localhost:5173";
const FILE = new URL("../.seed-account.json", import.meta.url);

interface SeedAccount {
  name: string;
  email: string;
  password: string;
}

function isSeedAccount(value: unknown): value is SeedAccount {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "email" in value &&
    typeof value.email === "string" &&
    "password" in value &&
    typeof value.password === "string"
  );
}

function loadAccount(): SeedAccount {
  if (existsSync(FILE)) {
    const saved: unknown = JSON.parse(readFileSync(FILE, "utf8"));
    if (!isSeedAccount(saved)) throw new Error(`${FILE.pathname} is not a seed account.`);
    return saved;
  }
  const account = {
    name: "Seed User",
    email: "seed@formscript.test",
    password: randomBytes(18).toString("base64url"),
  };
  writeFileSync(FILE, `${JSON.stringify(account, null, 2)}\n`, { mode: 0o600 });
  return account;
}

function post(path: string, body: object) {
  return fetch(`${BASE_URL}/api/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL },
    body: JSON.stringify(body),
  });
}

async function seed() {
  const account = loadAccount();
  const { email, password } = account;

  let response = await post("sign-in/email", { email, password });
  const exists = response.ok;
  if (response.status === 401) response = await post("sign-up/email", account);

  if (!response.ok) {
    throw new Error(
      `${response.status} ${await response.text()}\nIf ${email} exists with another password, delete it from the local database and run this again.`,
    );
  }
  process.stdout.write(
    `Seed account ${exists ? "is ready" : "created"}: sign in with the details in .seed-account.json\n`,
  );
}

await seed().catch((error: unknown) => {
  console.error("Could not seed the account. Is `pnpm dev` running?", error);
  process.exitCode = 1;
});
