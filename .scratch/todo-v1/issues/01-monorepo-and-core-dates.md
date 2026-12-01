# 01 Monorepo skeleton and core date/sort helpers

Status: ready-for-agent
Blocked by: none

pnpm monorepo per `docs/architecture.md` (Stack): `packages/core`, `apps/server`, `apps/desktop` (empty placeholder package is fine), TypeScript strict, vitest, root scripts `test`, `typecheck`, `dev:server`, `dev:desktop`.

In `packages/core`:
- Chile date helpers (`America/Santiago`, DST-correct): `today(now)`, add days, Monday-start week math, `windowEnd(today)` = Sunday of the fourth week after the current week (`Tab 1.md` › Recurring series › Generation).
- Fractional-index sort keys (between, before-first, after-last, n keys between).
- Shared zod schemas/types for Category, Series, Todo, matching the data model (field names, `field_versions`, `overridden_fields`).

Done when: tests cover DST transitions, week boundaries and windowEnd.
