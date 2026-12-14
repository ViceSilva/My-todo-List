// Usage: pnpm --filter @todo/server create-user <email>
// The password is read from stdin (prompted when interactive, so it stays out of shell history).
import { z } from "zod";
import { createPool } from "../db.ts";
import { migrate } from "../migrate.ts";
import { createUser } from "../users.ts";
import { readPassword } from "./readPassword.ts";

const MIN_PASSWORD_LENGTH = 12;

async function main() {
  const email = z.email().safeParse(process.argv[2]);
  if (!email.success) throw new Error("Usage: create-user <email>");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const password = await readPassword();
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const pool = createPool(url);
  try {
    await migrate(pool);
    await createUser(pool, email.data, password);
    console.log(`Created user ${email.data}.`);
  } finally {
    await pool.end();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
