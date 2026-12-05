import type { Transport } from "./engine.ts";
import { PullResponse, PushResponse, type Op } from "./sync.ts";

export interface HttpTransportOptions {
  /** Server origin, e.g. `https://api.example.com`. */
  baseUrl: string;
  /** Session token, sent as a bearer header. */
  token: string;
  fetch?: typeof fetch;
}

/** A non-2xx answer from the server; `status` 401 means the session is gone. */
export class HttpError extends Error {
  readonly status: number;

  // No parameter property: Node's type stripping (the server runs .ts directly) rejects them.
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "HttpError";
  }
}

/** `Transport` over the server's `POST /sync/push` and `GET /sync/pull`. Throws `HttpError` on any non-2xx answer. */
export function httpTransport(opts: HttpTransportOptions): Transport {
  const doFetch = opts.fetch ?? fetch;
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await doFetch(new URL(path, opts.baseUrl), {
      ...init,
      headers: { authorization: `Bearer ${opts.token}`, ...(init.body ? { "content-type": "application/json" } : {}) },
    });
    if (!res.ok) throw new HttpError(`${init.method ?? "GET"} ${path} failed: ${res.status}`, res.status);
    return res.json();
  };
  return {
    push: async (ops: Op[], deviceId: string) =>
      PushResponse.parse(await call("/sync/push", { method: "POST", body: JSON.stringify({ device_id: deviceId, ops }) })),
    pull: async (since: number) => PullResponse.parse(await call(`/sync/pull?since=${since}`)),
  };
}
