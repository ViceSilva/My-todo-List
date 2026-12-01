# Todo App — Product Spec

Nov 17, 2026 · @Vice

## Overview

A personal, minimalist weekly todo planner heavily inspired by TeuxDeux, built as a Windows desktop app first and an Android app later.

- **Users:** one user (the owner). No sharing, no multi-tenant scaling concerns.
- **Platforms:** a Windows desktop app for v1 (no web app). The Android app comes later and shows the daily view only.
- **Time zone:** hardcoded to Chile (America/Santiago) for all date logic.
- **Sync:** automatic and near real-time across devices, with no refresh button. Offline editing is required.
- **Look and feel:** minimalist. Days are shown as side-by-side columns as in TeuxDeux, with a collapsible backlog below. Light and dark mode.

## Todos

A todo is a draggable item that lives on one day or in the backlog.

| Field | Required | Notes |
| --- | --- | --- |
| Title | Yes | For series instances, the title comes from the series and can't be edited per instance |
| Description | No | Free text |
| Start time | No | Time of day |
| Duration | No | Minutes |
| Category | No | At most one |
| Overdue behavior | Yes | Move forward or stay (see below) |
| Done | Yes | Toggled by clicking the todo |
| Version | Yes | Increments on every change; used for sync conflicts |

**Ordering within a column:** untimed todos come first, in manual drag order. Timed todos follow, sorted by start time. Timed todos can't be dragged within a day; their position changes only when their start time changes. In the backlog, every todo uses manual drag order and start time is ignored.

**Overdue behavior:**

- **Move forward:** if it isn't done by the end of its day, the nightly rollover moves it to the next day (see Rollover job). This is the default for one-off todos.
- **Stay:** the todo stays on its original day as an open, unfinished item, and can be completed like any other todo. This is the default for series instances.
- Both defaults can be changed per todo.

## Categories and filtering

The user creates, edits and deletes color-coded categories. Each todo has at most one category.

- **Filter:** show only the todos of one selected category. The filter applies to every view and to the backlog.
- **Deleting a category:** every todo in it becomes uncategorized; nothing is deleted.

## Views and navigation

The desktop app has three views. Each one shows days as side-by-side columns.

| View | Columns | Arrow navigation | Platform |
| --- | --- | --- | --- |
| Week | Monday–Sunday (7) | ±1 week | Desktop |
| Workweek | Monday–Friday (5) | ±1 week | Desktop |
| Day | 1 | ±1 day | Desktop and Android (only view on Android) |

- Weeks start on Monday.
- Navigation is with arrows only for v1. Each arrow jumps one chunk of the current view.
- **Backlog:** a single general backlog sits in a collapsible panel below the day columns. Any todo, including a series instance, can be dragged between days and the backlog.
- **Drag and drop:** todos move between days, between a day and the backlog, and reorder within a column (untimed todos only on a day; any todo in the backlog).
- **Shortcuts:** copied from TeuxDeux; see Keyboard shortcuts below.
- **Themes:** light and dark mode.

## Keyboard shortcuts

These are copied from TeuxDeux's official list ([source](https://support.teuxdeux.com/article/45-pro-tips)) and apply when no text field is focused.

| Shortcut | Action |
| --- | --- |
| \[ | Previous chunk of the current view (same as the left arrow) |
| \] | Next chunk of the current view (same as the right arrow) |
| Ctrl + \[ | Back one week, in any view |
| Ctrl + \] | Forward one week, in any view |
| Ctrl + Shift + H | Jump back to the chunk containing today |
| Ctrl + Shift + ? | Show the shortcuts help panel |

Not copied: TeuxDeux's search (Ctrl + Shift + F) and undo-delete (Ctrl + Shift + Z), since both features are out of scope for v1.

## Recurring series

A series is a rule that makes the server create real todo instances automatically. Once created, an instance behaves like any other todo.

| Type | Rule | Example |
| --- | --- | --- |
| Daily | Every day, Monday–Sunday | Take vitamins |
| Workdays | Monday–Friday | Check inbox |
| Chosen weekdays | User picks the days | Mon, Wed, Fri: gym |
| Biweekly | Every other week on a chosen weekday; the week of the first instance counts as week 1 | Every other Thursday |
| Monthly | 1st, 2nd, 3rd, 4th or last chosen weekday of the month | 2nd Thursday, last Friday |

Monthly has no "5th" option, so every monthly rule always has a matching date.

**Generation:**

- The server keeps instances generated through the Sunday of the fourth week after the current week, so only whole weeks are ever generated and the boundary moves once a week.
- Instances are only created for today and the future, never backfilled into the past.
- A new series fills its window right away.
- Each instance is identified by series ID plus scheduled date, so it is never created twice. The scheduled date is the date the rule produced; it never changes, even when the instance is moved.

**Editing:**

- The title belongs to the series. Renaming the series renames every instance, past and future, including done ones. An instance's title can't be edited on its own.
- Every other field (description, time, duration, category, overdue behavior) can be edited per instance.
- Each instance tracks which fields the user has changed on it. When a series field changes (time, duration, category, description, overdue behavior), it is applied to instances from tomorrow on that haven't been changed in that same field. Example: an instance moved by hand to another day stays on that day when the series moves to a third day, but it still takes a new series time if its time was never changed.
- **Changing the rule** reconciles instances from tomorrow on instead of moving them. Instances that still match the new rule stay, missing dates are generated, and instances that no longer match are deleted only if the user never changed any of their fields. Instances the user changed stay where they are, still in the series. A deleted instance is never recreated, even if the new rule produces its scheduled date again.
- Moving an instance to another day or to the backlog keeps it in the series. The series creates instances but doesn't pin them to their dates.

**Deleting:**

- Deleting one instance is allowed. It stays deleted; the server records it and won't recreate it.
- Deleting the series removes its unfinished instances dated today or later, plus its unfinished instances in the backlog, and stops generation. Done instances and instances dated before today are kept.

## Rollover job

Shortly after midnight Chile time, a server job moves every unfinished "move forward" todo dated before today to today. Because it sweeps all past days, nothing is left behind: a missed night, a past todo that was unchecked, or one switched to "move forward" later are all picked up on the next run. Running it twice changes nothing, and running after midnight also covers the night Chile springs forward, when midnight doesn't exist.

- "Stay" todos aren't touched. They remain open on their day until the user completes them.
- Rolled-over untimed todos go above today's existing untimed todos, keeping their previous order. Timed todos sort by start time as usual.
- It also applies to series instances set to "move forward". For daily series this can leave several open copies on the same day, which is accepted.
- The same nightly run also extends the series window.
- Clients never do rollover or generation themselves. They receive the results through sync.

## Sync, offline and conflicts

The server database is the source of truth. Clients edit locally, including offline, then push changes and receive other devices' changes automatically.

- **Real-time:** a change on one device appears on the others within seconds, with no manual refresh.
- **Offline:** every edit works offline. Changes queue locally and are pushed when the device is back online.
- **Versions:** each todo, series and category has a version number that the server increments on every change, and the server remembers which fields each version changed. A client sends each change along with the version it was based on.
- **No conflict:** if the base version matches the server's current version, the change is applied as is.

**When the base version is stale** (another device, or a server job such as rollover, changed the record first). Conflicts are resolved field by field:

| Change from the stale device | Result |
| --- | --- |
| Create a todo | Always kept |
| Delete a todo | Always wins, even over completion |
| Check or uncheck done | Wins over the server's done state. If both devices changed the done state, done wins |
| Any other field edit (title, time, day, order, category…) | Applied, except on fields the server also changed since the base version; on those the server's value wins |

Precedence: delete, then done state, then field by field. Example: a description edited offline at 11 pm still lands after rollover moved the todo at midnight, because only the day changed on the server.

Series and categories follow the same rules. A todo assigned to a category that was deleted meanwhile becomes uncategorized, and a stale edit to a deleted series is dropped.

## Accounts and security

A single account signs in with email and password.

- Passwords are stored only as a slow salted hash (bcrypt or Argon2), never in plain text.
- All traffic uses HTTPS. Sessions or tokens expire and can be revoked.
- Login attempts are rate-limited.

## Out of scope for v1

Reminders and notifications, undo, search, time zone handling beyond Chile, multiple backlogs, sharing or multiple users, and date-picker navigation.

## Open questions

None right now. All earlier questions are resolved in the sections above.

Technical design: Architecture
