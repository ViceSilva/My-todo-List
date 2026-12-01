# Sync conflicts resolve per field, not per record

When a device pushes a change based on a stale version of a todo, series or category, only the fields the server also changed since that base version are dropped; fields only the device changed still apply. Delete always wins, and done wins over not-done, as before. We chose this over the simpler "stale edit loses every field" rule because server-side changes (rollover, series edits) bump versions constantly, so whole-record rejection would silently discard most offline edits, e.g. a description written at 11 pm lost because rollover moved the todo at midnight. The cost is that the server must know which fields changed after each version, not just the current version number.

A stale field loses only to a change made by another device or a server job. Each `field_versions` entry records who made the change (the pushing session's id, or `server` for rollover, series propagation and other jobs), and a device's own earlier change never counts against its later edits. Without this, a second edit queued while the device's first op was in flight (or after a lost response or a restart) carries the old base and would be dropped against the device's own first edit; letting the client move its base up instead depended on the order of pushes and pulls and lost edits when that order varied.

## Consequences

- Two edits from the same device to the same field apply in push order, whatever their base versions.
- An assignment to a category that was deleted meanwhile leaves the todo uncategorized.
- A stale edit to a deleted series is dropped.
