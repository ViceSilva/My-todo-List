// Usage: pnpm --filter @todo/mcp login <server-url> <email>
// Signs in as a device named "Claude (MCP)" and prints its session token for TODO_TOKEN.
// The session shows in the server's session list and can be revoked like any device.
import { readPassword } from "./readPassword.ts";

const DEVICE_NAME = "Claude (MCP)";

async function main() {
  const [server, email] = process.argv.slice(2);
  if (!server || !email) throw new Error("Usage: login <server-url> <email>");
  const origin = new URL(server).origin;
  const res = await fetch(new URL("/auth/login", origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: await readPassword(process.stdin, process.stderr), device_name: DEVICE_NAME }),
  });
  if (res.status === 401 || res.status === 400) throw new Error("Email or password is incorrect.");
  if (!res.ok) throw new Error(`The server answered ${res.status}.`);
  const { token } = (await res.json()) as { token: string };
  console.error(`Signed in as "${DEVICE_NAME}". Add the server to Claude Code with:\n`);
  console.error(`claude mcp add todo --scope user -e TODO_SERVER_URL=${origin} -e TODO_TOKEN=<token> -- node ${process.cwd().replaceAll("\\", "/")}/src/index.ts\n`);
  console.log(token);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
