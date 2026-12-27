# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The v1 client is a Windows desktop app (Electron + React), so its UI is a web renderer. The Android app (`apps/mobile`, Expo, day view only) carries the same look in React Native. Switch this to `adaptive` when Android design work gets its own pass.

## Users

One user: the owner. They plan their own week across days and a backlog, on a Windows desktop now and on an Android phone. There is no sharing, no team and no second account.

## Product Purpose

A personal, minimalist weekly todo planner. Todos sit on a day or in the backlog, series create recurring todos automatically, and every device stays in sync, offline edits included. Success means the week can be planned and updated at a glance, with nothing to maintain: unfinished todos roll forward on their own, and no device ever needs a refresh.

## Positioning

A single-person planner built around a week of side-by-side day columns, the way TeuxDeux lays out a week. It adds things that layout alone doesn't give: offline-first editing with automatic near-real-time sync, per-field conflict rules (delete wins, then done wins, then field by field), server-made series instances that can be moved freely, and a nightly rollover in Chile time.

## Operating Context

- Used throughout the day on a Windows desktop: glancing at the week, adding todos, ticking them done, and dragging them between days and the backlog.
- Layouts: Week (Mon–Sun), Workweek (Mon–Fri) and Day. Arrows move one chunk at a time; weeks start on Monday.
- Keyboard shortcuts work when no text field is focused: TeuxDeux's (`[` `]`, `Ctrl+[` `Ctrl+]`, `Ctrl+Shift+H`, `Ctrl+Shift+?`), plus keys to walk, move, complete and search todos (listed in the in-app help).
- All dates follow Chile time (America/Santiago). Rollover runs shortly after midnight, and the client never runs rollover or series generation itself.
- Source documents: spec `Tab 1.md`, `docs/architecture.md`, vocabulary `GLOSSARY.md`, decisions `docs/adr/`.

## Capabilities and Constraints

- **Todos:** title, optional description, start time, duration and one category, plus an overdue behavior (Move forward or Stay) and a done state. Clicking a todo toggles done. A todo starting with `#` is a section heading; `---` is a divider.
- **Ordering:** untimed todos come first in manual drag order, then timed todos sorted by start time. Timed todos can't be dragged within a day. In the backlog everything follows manual order.
- **Categories:** color-coded. Deleting a category leaves its todos uncategorized.
- **Views:** named sets of categories, picked from tabs above the planner; a view applies to every layout and the backlog. A todo added in a view takes its first category. Desktop only, kept in the local settings file.
- **Series:** five rules (daily, workdays, chosen weekdays, biweekly, monthly). The title belongs to the series; other fields can be overridden per instance.
- **Light and dark mode** are required. The theme follows the OS unless the user picks one.
- **Terminology is fixed by `GLOSSARY.md`.** Use Todo (not task), Backlog (not inbox), Done (not completed), Series and Instance (not recurring todo or occurrence), and Category (not tag).
- **Desktop helpers:** undo and redo, search and commands, quick-add marks (`@time`, `~duration`, `#category`, `>day`), a global quick-add box, optional start-time reminders, a month calendar, a week review, a focus timer and Markdown/JSON backup. They run in the desktop client only; the server and sync rules are unchanged.
- **Out of scope:** time zones beyond Chile, multiple backlogs and sharing.

## Brand Commitments

- The product name is "Todo".
- The look must be minimalist, with days as side-by-side columns and a collapsible backlog below.
- TeuxDeux is the explicit reference for the week layout and the keyboard shortcuts. Do not copy its name, branding or visual identity.

## Evidence on Hand

None. This is a personal tool with no customers, testimonials or metrics, and none should be invented.

## Product Principles

1. **Calm and minimal.** The week view stays quiet; features stay out of sight until needed instead of adding chrome.
2. **Fast capture.** Adding, moving or completing a todo takes one click, drag or keystroke, with no forms in the way.
3. **Keyboard-friendly.** Common navigation stays reachable without the mouse.
4. **Trustworthy sync.** Offline edits and conflicts are never lost silently. When the server refuses a change, the user is told.
