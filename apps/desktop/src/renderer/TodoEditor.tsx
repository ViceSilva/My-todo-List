import { useEffect, useState, type FormEvent } from "react";
import type { OverdueBehavior, Todo } from "@todo/core";
import { useLiveQuery } from "./hooks.ts";
import { usePlanner } from "./context.ts";

type Draft = {
  title: string;
  date: string;
  description: string;
  start_time: string;
  duration_min: string;
  category_id: string;
  overdue_behavior: OverdueBehavior;
};

const draftOf = (t: Todo): Draft => ({
  title: t.title,
  date: t.date ?? "",
  description: t.description ?? "",
  start_time: t.start_time ?? "",
  duration_min: t.duration_min?.toString() ?? "",
  category_id: t.category_id ?? "",
  overdue_behavior: t.overdue_behavior,
});

/** The draft as todo fields; empty optional inputs mean "none". */
function fieldsOf(d: Draft) {
  const minutes = Number.parseInt(d.duration_min, 10);
  return {
    title: d.title.trim(),
    date: d.date || null,
    description: d.description.trim() || null,
    start_time: d.start_time || null,
    duration_min: minutes > 0 ? minutes : null,
    category_id: d.category_id || null,
    overdue_behavior: d.overdue_behavior,
  };
}

/**
 * Edits every field of one todo and saves only the fields that changed, so a series
 * instance records overrides just for what the user touched. Instance titles belong to
 * the series and are read-only here.
 */
export function TodoEditor({ todo, onClose }: { todo: Todo; onClose: () => void }) {
  const { history } = usePlanner();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [draft, setDraft] = useState(() => draftOf(todo));
  const isInstance = todo.series_id !== null;
  const set = <K extends keyof Draft>(key: K) => (e: { target: { value: string } }) => setDraft({ ...draft, [key]: e.target.value as Draft[K] });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function save(e: FormEvent) {
    e.preventDefault();
    const before = fieldsOf(draftOf(todo));
    const after = fieldsOf(draft);
    const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => v !== before[k as keyof typeof before]));
    if (isInstance) delete changed.title;
    if (Object.keys(changed).length > 0) void history.edit(todo, changed);
    onClose();
  }

  function remove() {
    void history.remove([todo]);
    onClose();
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="editor"
        role="dialog"
        aria-modal="true"
        aria-label="Edit todo"
        onSubmit={save}
        onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), e.currentTarget.requestSubmit())}
      >
        <label className="field">
          Title
          <input value={draft.title} onChange={set("title")} readOnly={isInstance} required autoFocus={!isInstance} />
        </label>
        {isInstance && <p className="hint">The title comes from the series.</p>}
        <label className="field">
          Date (empty = backlog)
          <input type="date" value={draft.date} onChange={set("date")} />
        </label>
        <label className="field">
          Description
          <textarea rows={3} value={draft.description} onChange={set("description")} />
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
            <select value={draft.overdue_behavior} onChange={set("overdue_behavior")}>
              <option value="move_forward">Move forward</option>
              <option value="stay">Stay</option>
            </select>
          </label>
        </div>
        <div className="actions">
          <button type="button" className="danger" onClick={remove}>
            Delete
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!draft.title.trim()}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
