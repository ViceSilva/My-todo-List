# 05 Series generation and propagation on the server

Status: ready-for-agent
Blocked by: 02, 04

Run inside the push transaction when a series op is applied: create -> fill window; rename -> all instances incl. done; field change -> instances with series_date >= tomorrow not overriding that field; rule change -> reconcile (ADR 0002); delete instance -> deleted_by=user; delete series -> unfinished instances dated today+ or in backlog. Bump version, field_versions and seq on every touched row. See `docs/architecture.md` › Series changes and `Tab 1.md` › Recurring series. Use a fake clock in tests.
