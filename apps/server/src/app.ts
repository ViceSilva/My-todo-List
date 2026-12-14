import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type pg from "pg";
import { z } from "zod";
import {
  authenticate,
  createMcpToken,
  createSession,
  dummyPasswordHash,
  listMcpTokens,
  listSessions,
  revokeMcpToken,
  revokeSession,
  setMcpTokenExpiry,
  sessionIsLive,
  verifyPassword,
  type SessionUser,
} from "./auth.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { createUser, EmailTakenError, findUserByEmail } from "./users.ts";
import { MAX_PASSWORD_LENGTH, MCP_TOKEN_MAX_DAYS, MIN_PASSWORD_LENGTH, PullQuery, PushEnvelope, addDays, today, type OpResult } from "@todo/core";
import { currentSeq, pull, pushOp, type SeriesHook } from "./sync.ts";
import { SyncHub } from "./syncHub.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** Set on every route inside the authenticated scope. */
    auth: SessionUser;
  }
  interface FastifyInstance {
    /** Notifies connected devices of a new seq; server jobs call it after their commits. */
    syncHub: SyncHub;
  }
}

export interface AppOptions {
  pool: pg.Pool;
  /** Login attempts allowed per client IP per window. */
  loginRateLimit?: { max: number; timeWindowMs: number };
  /** Invite code required to create an account. Unset disables sign-up (the route is not registered). */
  signupCode?: string;
  /** Sign-up attempts allowed per client IP per window (default 5 per 15 minutes). */
  registerRateLimit?: { max: number; timeWindowMs: number };
  logger?: FastifyServerOptions["logger"];
  /** Behind Caddy, so the client IP comes from X-Forwarded-For. */
  trustProxy?: boolean;
  /** Runs inside the push transaction after each applied series op (ticket 05: instances). */
  onSeriesOp?: SeriesHook;
  syncHub?: SyncHub;
  /** How often open sockets re-check their session (default 5 minutes). */
  socketRecheckMs?: number;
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
const RegisterBody = z.object({
  email: z.email().max(254),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  signup_code: z.string().max(1024),
  device_name: z.string().trim().min(1).max(100).optional(),
});
const SessionParams = z.object({ id: z.uuid() });
const CreateTokenBody = z.object({ name: z.string().trim().min(1).max(100), expires_on: z.iso.date() });
const UpdateTokenBody = z.object({ expires_on: z.iso.date() });

const sha256 = (s: string) => createHash("sha256").update(s).digest();
/** Constant-time string comparison (hashing first makes the lengths equal). */
const sameSecret = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

const INVALID_LOGIN = { error: "invalid_credentials", message: "Email or password is incorrect." };
const BAD_EXPIRY = {
  error: "invalid_expiry",
  message: `The expiry date must be from today to ${MCP_TOKEN_MAX_DAYS} days ahead.`,
};
const FORBIDDEN = { error: "forbidden", message: "Sign in on a device to manage sessions and tokens." };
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
  // Clients never send data over the socket, so keep inbound messages tiny.
  await app.register(websocket, { options: { maxPayload: 1024 } });
  const hub = opts.syncHub ?? new SyncHub();
  app.decorate("syncHub", hub);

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

  const signupCode = opts.signupCode;
  if (signupCode) {
    const regLimit = opts.registerRateLimit ?? { max: 5, timeWindowMs: 15 * 60_000 };
    app.post(
      "/auth/register",
      { config: { rateLimit: { max: regLimit.max, timeWindow: regLimit.timeWindowMs } } },
      async (req, reply) => {
        const body = parse(RegisterBody, req.body);
        if (!sameSecret(body.signup_code, signupCode)) {
          return reply.code(403).send({ error: "invalid_signup_code", message: "That sign-up code is not valid." });
        }
        try {
          const userId = await createUser(pool, body.email, body.password);
          const token = await createSession(pool, userId, body.device_name ?? null);
          return reply.code(201).send({ token });
        } catch (err) {
          if (err instanceof EmailTakenError) {
            return reply.code(409).send({ error: "email_taken", message: "That email is already registered." });
          }
          throw err;
        }
      },
    );
  }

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
      hub.closeSession(req.auth.userId, req.auth.sessionId);
      return reply.code(204).send();
    });

    // Sessions and tokens are managed from a device session, so an MCP token can't mint or extend tokens.
    const deviceOnly = async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.auth.kind !== "device") return reply.code(403).send(FORBIDDEN);
    };
    const expiryInRange = (expiresOn: string) => {
      const now = today(new Date());
      return expiresOn >= now && expiresOn <= addDays(now, MCP_TOKEN_MAX_DAYS);
    };

    authed.get("/auth/tokens", { preHandler: deviceOnly }, async (req) => listMcpTokens(pool, req.auth.userId));

    authed.post("/auth/tokens", { preHandler: deviceOnly }, async (req, reply) => {
      const body = parse(CreateTokenBody, req.body);
      if (!expiryInRange(body.expires_on)) return reply.code(400).send(BAD_EXPIRY);
      return reply.code(201).send(await createMcpToken(pool, req.auth.userId, body.name, body.expires_on));
    });

    authed.patch("/auth/tokens/:id", { preHandler: deviceOnly }, async (req, reply) => {
      const { id } = parse(SessionParams, req.params);
      const body = parse(UpdateTokenBody, req.body);
      if (!expiryInRange(body.expires_on)) return reply.code(400).send(BAD_EXPIRY);
      const token = await setMcpTokenExpiry(pool, req.auth.userId, id, body.expires_on);
      return token ?? reply.code(404).send();
    });

    authed.delete("/auth/tokens/:id", { preHandler: deviceOnly }, async (req, reply) => {
      const { id } = parse(SessionParams, req.params);
      const revoked = await revokeMcpToken(pool, req.auth.userId, id);
      if (revoked) hub.closeSession(req.auth.userId, id);
      return reply.code(revoked ? 204 : 404).send();
    });

    authed.get("/auth/sessions", { preHandler: deviceOnly }, async (req) => {
      const sessions = await listSessions(pool, req.auth.userId);
      return sessions.map((s) => ({ ...s, current: s.id === req.auth.sessionId }));
    });

    authed.delete("/auth/sessions/:id", { preHandler: deviceOnly }, async (req, reply) => {
      const { id } = parse(SessionParams, req.params);
      const revoked = await revokeSession(pool, req.auth.userId, id);
      if (revoked) hub.closeSession(req.auth.userId, id);
      return reply.code(revoked ? 204 : 404).send();
    });

    authed.post("/sync/push", async (req) => {
      const { device_id: writer, ops } = parse(PushEnvelope, req.body);
      const userId = req.auth.userId;
      const results: OpResult[] = [];
      const onReject = (opId: string, err: unknown) => req.log.warn({ err, opId }, "sync op rejected");
      // One transaction per op, in order, so a failure keeps earlier ops applied.
      for (const op of ops) {
        results.push(await pushOp(pool, { userId, writer }, op,{ onSeriesOp: opts.onSeriesOp, onReject }));
      }
      const seq = await currentSeq(pool, userId);
      if (results.some((r) => r.status === "applied")) hub.notify(userId, seq);
      return { results, seq };
    });

    authed.get("/sync/pull", async (req) => {
      const { since } = parse(PullQuery, req.query);
      return pull(pool, req.auth.userId, since);
    });

    // Only announces new seqs; data still travels over push and pull.
    authed.get("/sync/ws", { websocket: true }, async (socket, req) => {
      const { userId, sessionId } = req.auth;
      const remove = hub.add(userId, sessionId, socket);
      // Sockets don't slide the session's expiry, so re-check it now and then.
      const recheck = setInterval(() => {
        sessionIsLive(pool, sessionId).then(
          (live) => live || hub.closeSession(userId, sessionId),
          () => {},
        );
      }, opts.socketRecheckMs ?? 5 * 60_000);
      recheck.unref();
      socket.on("close", () => {
        clearInterval(recheck);
        remove();
      });
      socket.send(JSON.stringify({ type: "seq", seq: await currentSeq(pool, userId) }));
    });
  });

  return app;
}
