# Todo

A personal weekly todo planner for one user. Todos live on days or in the backlog, recurring work comes from series, and every device stays in sync.

## Language

### Planning

**Todo**:
One item the user plans to do, placed either on a day or in the backlog.
_Avoid_: Task, item, entry

**Backlog**:
The single undated list of todos that sits below the day columns.
_Avoid_: Inbox, someday list

**Done**:
The state of a todo the user has marked as finished.
_Avoid_: Completed, checked, finished

**Overdue behavior**:
A todo's setting for what happens if it isn't done by the end of its day: either **Move forward** or **Stay**.
_Avoid_: Carry-over setting

**Move forward**:
Overdue behavior where an unfinished todo is carried to today by rollover.

**Stay**:
Overdue behavior where an unfinished todo remains on its original day until it is done.

**Rollover**:
The nightly move of every unfinished Move-forward todo dated before today onto today.
_Avoid_: Carry-over, migration

**Category**:
A user-defined, color-coded label; a todo has at most one.
_Avoid_: Tag, list, project

### Recurrence

**Series**:
A recurrence rule plus shared fields (title and defaults) from which the server creates instances.
_Avoid_: Recurring todo, repeat, template

**Recurrence rule**:
The pattern that decides a series' dates: daily, workdays, chosen weekdays, biweekly or monthly.
_Avoid_: Schedule, frequency

**Instance**:
A todo created by a series; it belongs to the series wherever it is moved.
_Avoid_: Occurrence, copy, series todo

**Scheduled date**:
The date the recurrence rule produced for an instance; it never changes, even when the instance is moved.
_Avoid_: Due date, original date

**Series window**:
The span of dates for which instances already exist: from today through the Sunday of the fourth week after the current week.
_Avoid_: Horizon, lookahead

**Deleted instance**:
A record that the user deleted the instance for a given scheduled date, so the series never recreates it.
_Avoid_: Exception, skip

### Viewing

**Layout**:
The arrangement of day columns: Week (Mon–Sun), Workweek (Mon–Fri) or Day.
_Avoid_: Mode

**Chunk**:
The span of days one layout shows at once, and so the step one arrow press moves.
_Avoid_: Page, period

**View**:
A named set of categories the user saves; picking it shows only their todos, across every layout and the backlog. Kept per device.
_Avoid_: Filter, workspace, board
