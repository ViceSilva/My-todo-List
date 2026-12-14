import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { readPassword } from "./readPassword.ts";

function capture() {
  const out = new PassThrough();
  let written = "";
  out.on("data", (d) => (written += d));
  return { out, written: () => written };
}

describe("readPassword", () => {
  it("never echoes the typed password when interactive", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const { out, written } = capture();
    const pending = readPassword(input, out);
    input.write("hunter2-hunter2\r");
    expect(await pending).toBe("hunter2-hunter2");
    expect(written()).not.toContain("hunter2");
    expect(written()).toContain("Password:");
  });

  it("reads piped input whole, minus the trailing newline", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: false });
    const { out, written } = capture();
    input.end("piped-secret\n");
    expect(await readPassword(input, out)).toBe("piped-secret");
    expect(written()).toBe("");
  });
});
