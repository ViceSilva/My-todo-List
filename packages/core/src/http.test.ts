import { describe, expect, it } from "vitest";
import { HttpError, httpTransport } from "./http.ts";

describe("httpTransport", () => {
  it("throws an HttpError carrying the status on a non-2xx answer", async () => {
    const transport = httpTransport({
      baseUrl: "https://todo.example",
      token: "t",
      fetch: async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    });
    const err = await transport.pull(0).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(401);
  });
});
