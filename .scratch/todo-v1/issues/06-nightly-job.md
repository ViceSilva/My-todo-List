# 06 Nightly job: rollover and window extension

Status: ready-for-agent
Blocked by: 05

Scheduler at 00:05 America/Santiago plus catch-up on startup via `job_runs`; idempotent. Rollover of every unfinished move-forward todo dated before today to today, placed above today's existing untimed todos keeping prior relative order; bumps version/field_versions(date, sort_key)/seq. Then extend every active series window to `windowEnd(today)`. Broadcast seq. Tests with a fake clock, including a missed night and the spring-forward night. See `docs/architecture.md` › Nightly job, `Tab 1.md` › Rollover job.
