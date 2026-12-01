# 04 Sync protocol: push, pull, conflict rules, WebSocket notify

Status: ready-for-agent
Blocked by: 03

Protocol zod schemas live in `packages/core` (ops: create/update/delete/set_done on todos, series, categories with op_id and base_version). Server: `POST /sync/push`, `GET /sync/pull?since=`, `processed_ops` idempotency, the field-by-field conflict rules exactly as in `docs/architecture.md` › Conflict rules (ADR 0001), category-delete nulls category_id, assignment to a deleted category -> null, instance title edits rejected, instance field edits added to `overridden_fields`. WebSocket broadcasts latest seq after every commit; authenticated. Series ops are accepted and stored here; their side effects (instances) come in ticket 05 via a hook.
