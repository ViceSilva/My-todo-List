import { useEffect, useState, type FormEvent } from "react";
import { addDays, dayOfWeek, today, weekStart, type LocalDate, type OverdueBehavior, type RuleType, type Series } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";

// The series list and the editor for all five rule types (Tab 1.md > Recurring series).

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ORDINALS: { value: Ordinal; label: string }[] = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: -1, label: "Last" },
];
const RULES: { value: RuleType; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "workdays", label: "Workdays (Mon–Fri)" },
  { value: "weekdays", label: "Chosen weekdays" },
  { value: "biweekly", label: "Every other week" },
  { value: "monthly", label: "Monthly" },
];

type Ordinal = 1 | 2 | 3 | 4 | -1;

type Draft = {
  title: string;
  description: string;
  start_time: string;
  duration_min: string;
  category_id: string;
  overdue_behavior: OverdueBehavior;
  rule_type: RuleType;
  /** Chosen weekdays (rule "weekdays"). */
  weekdays: number[];
  /** The single weekday of a biweekly or monthly rule. */
  day: number;
  ordinal: Ordinal;
  start_date: LocalDate;
};

function draftOf(s: Series | null): Draft {
  const start = s?.start_date ?? today(new Date());
  const single = s && (s.rule_type === "biweekly" || s.rule_type === "monthly") ? s.weekdays[0] : undefined;
  return {
    title: s?.title ?? "",
    description: s?.description ?? "",
    start_time: s?.start_time ?? "",
    duration_min: s?.duration_min?.toString() ?? "",
    category_id: s?.category_id ?? "",
    overdue_behavior: s?.overdue_behavior ?? "stay",
    rule_type: s?.rule_type ?? "daily",
    weekdays: s?.rule_type === "weekdays" ? [...s.weekdays] : [],
    day: single ?? dayOfWeek(start),
    ordinal: s?.monthly_ordinal ?? 1,
    start_date: start,
  };
}

/** Monday of the week holding the first `day` on or after `start`: week 1 of a biweekly series. */
function anchorWeek(start: LocalDate, day: number): LocalDate {
  return weekStart(addDays(start, (day - dayOfWeek(start) + 7) % 7));
}

/** The draft as series fields; an untouched biweekly rule keeps its stored anchor. */
function fieldsOf(d: Draft, original: Series | null) {
  const minutes = Number.parseInt(d.duration_min, 10);
  const single = d.rule_type === "biweekly" || d.rule_type === "monthly";
  const sameBiweekly =
    original?.rule_type === "biweekly" && d.rule_type === "biweekly" && original.weekdays[0] === d.day && original.start_date === d.start_date;
  return {
    title: d.title.trim(),
    description: d.description.trim() || null,
    start_time: d.start_time || null,
    duration_min: minutes > 0 ? minutes : null,
    category_id: d.category_id || null,
    overdue_behavior: d.overdue_behavior,
    rule_type: d.rule_type,
    weekdays: d.rule_type === "weekdays" ? [...d.weekdays].sort() : single ? [d.day] : [],
    monthly_ordinal: d.rule_type === "monthly" ? d.ordinal : null,
    anchor_week: d.rule_type !== "biweekly" ? null : sameBiweekly ? original.anchor_week : anchorWeek(d.start_date, d.day),
    start_date: d.start_date,
  };
}

/** "Mon, Wed", "Every other Thu", "Last Fri of the month"… */
export function describeRule(s: Pick<Series, "rule_type" | "weekdays" | "monthly_ordinal">): string {
  const day = (n: number | undefined) => (n ? DAYS[n - 1] : "?");
  switch (s.rule_type) {
    case "daily":
      return "Every day";
    case "workdays":
      return "Mon–Fri";
    case "weekdays":
      return [...s.weekdays].sort().map(day).join(", ");
    case "biweekly":
      return `Every other ${day(s.weekdays[0])}`;
    case "monthly":
      return `${ORDINALS.find((o) => o.value === s.monthly_ordinal)?.label ?? "?"} ${day(s.weekdays[0])} of the month`;
  }
}

function useEscape(onClose: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, enabled]);
}

/** Lists every series; opens the editor to create, edit or delete one. */
export function SeriesManager({ onClose }: { onClose: () => void }) {
  const all = useLiveQuery((a) => a.series(), []) ?? [];
  const [editing, setEditing] = useState<Series | "new" | null>(null);
  useEscape(onClose, editing === null);
  const live = all.filter((s) => s.deleted_at === null).sort((a, b) => a.title.localeCompare(b.title));

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor series-list" role="dialog" aria-modal="true" aria-label="Series">
        <h2>Series</h2>
        {live.length === 0 && <p className="hint">No recurring series yet.</p>}
        <ul>
          {live.map((s) => (
            <li key={s.id} className="series-row">
              <span className="series-title">{s.title}</span>
              <span className="series-rule">{describeRule(s)}</span>
              <button type="button" className="quiet" aria-label={`Edit ${s.title}`} onClick={() => setEditing(s)}>
                Edit
              </button>
            </li>
          ))}
        </ul>
        <div className="actions">
          <button type="button" onClick={() => setEditing("new")}>
            New series
          </button>
          <span className="spacer" />
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
      {editing && <SeriesEditor key={editing === "new" ? "new" : editing.id} series={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

/** Creates a series (`series` null) or edits one, sending only the changed fields. */
export function SeriesEditor({ series, onClose }: { series: Series | null; onClose: () => void }) {
  const api = useApi();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [draft, setDraft] = useState(() => draftOf(series));
  useEscape(onClose);
  const set =
    <K extends keyof Draft>(key: K, parse: (v: string) => Draft[K] = (v) => v as Draft[K]) =>
    (e: { target: { value: string } }) =>
      setDraft({ ...draft, [key]: parse(e.target.value) });
  const toggleDay = (day: number) =>
    setDraft({ ...draft, weekdays: draft.weekdays.includes(day) ? draft.weekdays.filter((d) => d !== day) : [...draft.weekdays, day] });
  const valid = draft.title.trim() !== "" && draft.start_date !== "" && (draft.rule_type !== "weekdays" || draft.weekdays.length > 0);

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const after = fieldsOf(draft, series);
    if (!series) {
      void api.createSeries(after);
    } else {
      const before = fieldsOf(draftOf(series), series);
      const changed = Object.fromEntries(
        Object.entries(after).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k as keyof typeof before])),
      );
      if (Object.keys(changed).length > 0) void api.editSeries(series.id, changed);
    }
    onClose();
  }

  function remove() {
    if (series) void api.deleteSeries(series.id);
    onClose();
  }

  const single = draft.rule_type === "biweekly" || draft.rule_type === "monthly";
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="editor" role="dialog" aria-modal="true" aria-label={series ? "Edit series" : "New series"} onSubmit={save}>
        <label className="field">
          Title
          <input value={draft.title} onChange={set("title")} required autoFocus />
        </label>
        <div className="row">
          <label className="field">
            Repeats
            <select value={draft.rule_type} onChange={set("rule_type", (v) => v as RuleType)}>
              {RULES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Starts
            <input type="date" value={draft.start_date} onChange={set("start_date")} required />
          </label>
        </div>
        {draft.rule_type === "weekdays" && (
          <fieldset className="weekdays">
            <legend>On</legend>
            {DAYS.map((name, i) => (
              <label key={name} className="day-check">
                <input type="checkbox" checked={draft.weekdays.includes(i + 1)} onChange={() => toggleDay(i + 1)} />
                {name}
              </label>
            ))}
          </fieldset>
        )}
        {single && (
          <div className="row">
            {draft.rule_type === "monthly" && (
              <label className="field">
                Which
                <select value={draft.ordinal} onChange={set("ordinal", (v) => Number(v) as Ordinal)}>
                  {ORDINALS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              On
              <select value={draft.day} onChange={set("day", Number)}>
                {DAY_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {draft.rule_type === "biweekly" && <p className="hint">The week of the first one counts as week 1.</p>}
        <label className="field">
          Description
          <textarea rows={2} value={draft.description} onChange={set("description")} />
        </label>
        <div className="row">
          <label className="field">
            Start time
            <input type="time" value={draft.start_time} onChange={set("start_time")} />
          </label>
          <label className="field">
            Duration (min)
            <input type="number" min={1} step={1} value={draft.duration_min} onChange={set("duration_min")} />
          </label>
        </div>
        <div className="row">
          <label className="field">
            Category
            <select value={draft.category_id} onChange={set("category_id")}>
              <option value="">None</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            If not done
            <select value={draft.overdue_behavior} onChange={set("overdue_behavior", (v) => v as OverdueBehavior)}>
              <option value="stay">Stay</option>
              <option value="move_forward">Move forward</option>
            </select>
          </label>
        </div>
        <div className="actions">
          {series && (
            <button type="button" className="danger" onClick={remove}>
              Delete series
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
