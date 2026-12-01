import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type pg from "pg";
import { z } from "zod";
import {
  authenticate,
  createSession,
  dummyPasswordHash,
  listSessions,
  revokeSession,
  verifyPassword,
  type SessionUser,
} from "./auth.ts";
import { findUserByEmail } from "./users.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** Set on every route inside the authenticated scope. */
    auth: SessionUser;
  }
}

export interface AppOptions {
  pool: pg.Pool;
  /** Login attempts allowed per client IP per window. */
  loginRateLimit?: { max: number; timeWindowMs: number };
  logger?: FastifyServerOptions["logger"];
  /** Behind Caddy, so the client IP comes from X-Forwarded-For. */
  trustProxy?: boolean;
}

/** Parses a request part with zod; failures become 400s via the error handler. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  return schema.parse(value);
}

const LoginBody = z.object({
  email: z.email(),
  password: z.string().min(1).max(1024),
  device_name: z.string().trim().min(1).max(100).optional(),
});
const SessionParams = z.object({ id: z.uuid() });

const INVALID_LOGIN = { error: "invalid_credentials", message: "Email or password is incorrect." };
const UNAUTHORIZED = { error: "unauthorized", message: "Sign in required." };

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { pool } = opts;
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false });

  app.setErrorHandler<Error & { statusCode?: number }>((err, req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: err.issues });
    }
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send(err);
    req.log.error(err);
    return reply.code(500).send({ error: "internal", message: "Internal server error." });
  });

  await app.register(rateLimit, { global: false });

  app.get("/health", async () => ({ ok: true }));

  const limit = opts.loginRateLimit ?? { max: 10, timeWindowMs: 15 * 60_000 };
  app.post(
    "/auth/login",
    { config: { rateLimit: { max: limit.max, timeWindow: limit.timeWindowMs } } },
    async (req, reply) => {
      const body = parse(LoginBody, req.body);
      const user = await findUserByEmail(pool, body.email);
      // Always run a hash check so timing doesn't reveal whether the email exists.
      const ok = await verifyPassword(user?.password_hash ?? (await dummyPasswordHash()), body.password);
      if (!user || !ok) return reply.code(401).send(INVALID_LOGIN);
      const token = await createSession(pool, user.id, body.device_name ?? null);
      return { token };
    },
  );

  // Everything registered in here requires a live session.
  await app.register(async (authed) => {
    authed.decorateRequest("auth", null as unknown as SessionUser);
    authed.addHook("onRequest", async (req, reply) => {
      const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
      const session = match ? await authenticate(pool, match[1]!) : null;
      if (!session) return reply.code(401).send(UNAUTHORIZED);
      req.auth = session;
    });

    authed.get("/me", async (req) => ({ id: req.auth.userId, email: req.auth.email }));

    authed.post("/auth/logout", async (req, reply) => {
      await revokeSession(pool, req.auth.userId, req.auth.sessionId);
      return reply.code(204).send();
    });

    authed.get("/auth/sessions", async (req) => {
      const sessions = await listSessions(pool, req.auth.userId);
      return sessions.map((s) => ({ ...s, current: s.id === req.auth.sessionId }));
    });

    authed.delete("/auth/sessions/:id", async (req, reply) => {
      const { id } = parse(SessionParams, req.params);
      const revoked = await revokeSession(pool, req.auth.userId, id);
      return reply.code(revoked ? 204 : 404).send();
    });
  });

  return app;
}
