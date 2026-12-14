import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";

/**
 * Reads a password: all of stdin when piped, or a prompted line with no echo when interactive.
 * The prompt goes to `output`; readline itself gets a sink that discards its echo.
 * (apps/server/src/cli/readPassword.ts is the original; keep them in step.)
 */
export async function readPassword(
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  if (!input.isTTY) return (await text(input)).replace(/\r?\n$/, "");
  const sink = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input, output: sink, terminal: true });
  output.write("Password: ");
  try {
    return await rl.question("");
  } finally {
    rl.close();
    output.write("\n");
  }
}
