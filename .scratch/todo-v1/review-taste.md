# Review: open taste questions for todo-v1

Status: ready-for-human

Six review rounds (standards + spec) ended with no important findings. These judgement calls remain for a human decision. Each line names the area; reviewers cite file:line in their reports.

- Ticket Status "resolved" not a triage role string; no ## Comments note.
- UI wording vs glossary: "No recurring series yet", "Repeats", "If not done".
- Code comments cite ticket numbers (05/06).
- Duplication: todoEditable/seriesEditable/*CreateFields; TodoEditor vs SeriesEditor Draft/draftOf/fieldsOf/Escape effect.
- Repeated switches: biweekly||monthly in SeriesEditor; RULES vs describeRule; op.entity ternaries.
- settings.ts hand-written validators, Settings.date as string.
- app.ts parse() middle man; optional onSeriesOp hook seam; (client, userId) data clump; series_date naming.
- Series field propagation selects by scheduled date, not current date (spec ambiguous).
- Sort keys computed against filtered (visible) todos; new todo while filtered gets no category.
- Biweekly anchor = start_date week, can be off by a week when start_date is in the past.
- "System" theme option and extra persisted settings (scope creep, harmless).
- OverridableField vs OverriddenField naming (overridden_fields now means "touched"); import aliases ENTITY_TABLE as TABLE, SERIES_PROPAGATED_FIELDS as PROPAGATED.
- Duplicated 3-line override block in server sync.ts; SERIES_COPIED_FIELDS derived from todoFields (coupling); double blank line in engine.ts.
- WebSocket checks session only at handshake (revoked session's open socket keeps receiving seq notices).
- Sign-in accepts http: server URLs (needed for local dev; spec says HTTPS).
- build.publish.owner is the placeholder YOUR_GITHUB_USER (user must fill in).
- rejectedMessage says "repeating todo" (glossary: Series); raw reason codes (invalid, db_error:22003) shown in the user notice; pushOp hooks intersection type.
- (known limitation, judge severity yourself) the client's list of sent-but-unanswered ops is in memory only; an app restart between a lost response and the retry loses it.
- applyOp seen-check looks up op_id without user_id (cross-user UUID collision only).
- Planner re-key moves + final move are separate ops, not atomic (failure partway shows an error).
- OpResult.versions now unused by the client (extra lockRow per op; architecture.md still lists it).
- SQLite downgrade (user_version > 2) silently re-stamped to 2.
- Session ids visible to the same user's devices via field_versions (not a security issue; could be documented).
- Theoretical window (engine.ts ~190-198): an edit made during a running sync's pull can fold into an unsent op with an older base (too narrow to rate).
- Series create path writes generated_until as SERVER_WRITER (rule-change path uses the pusher); harmless, docs vs code.
- Migration 003 header comment still says "session id"; missing space app.ts:128 `op,{`.
- No test for device B's stale edit losing to a propagation triggered by device A.
- Device id not tied to a session: copying the app-data folder to a second PC makes both share one writer id.
- Clients built before device_id get their whole push refused until updated (nothing deployed yet).
