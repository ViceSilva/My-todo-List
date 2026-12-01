# Sync conflicts resolve per field, not per record

When a device pushes a change based on a stale version of a todo, series or category, only the fields the server also changed since that base version are dropped; fields only the device changed still apply. Delete always wins, and done wins over not-done, as before. We chose this over the simpler "stale edit loses every field" rule because server-side changes (rollover, series edits) bump versions constantly, so whole-record rejection would silently discard most offline edits, e.g. a description written at 11 pm lost because rollover moved the todo at midnight. The cost is that the server must know which fields changed after each version, not just the current version number.

## Consequences

- An assignment to a category that was deleted meanwhile leaves the todo uncategorized.
- A stale edit to a deleted series is dropped.
