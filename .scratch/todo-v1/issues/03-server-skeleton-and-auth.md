# 03 Server skeleton, schema and auth

Status: ready-for-agent
Blocked by: 01

`apps/server`: Fastify, Postgres migrations for all seven tables (`docs/architecture.md` › Data model, including `field_versions`, unique (series_id, series_date)), Argon2id passwords, session tokens (hash stored, revocable, long-lived), login rate limiting with generic errors, `create-user` CLI, zod-validated bodies, `.env.example`. `docker-compose.dev.yml` (Postgres) at repo root and `deploy/` (compose: Postgres, server, Caddy with HSTS, nightly pg_dump into `deploy/backups/`). Postgres tests skip when `DATABASE_URL` is unset.
