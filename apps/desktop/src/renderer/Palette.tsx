import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { LocalDate, Todo } from "@todo/core";
import { useLiveQuery } from "./hooks.ts";
import { labelOf, longLabel } from "./format.ts";
import { parseQuickAdd } from "./quickAdd.ts";

// Ctrl+K: search every todo, run any command, jump to a date or add a todo.

export type Command = { label: string; keywords?: string; hint?: string; run: () => void };

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const matches = (text: string, words: string[]) => words.every((w) => text.includes(w));

export function Palette({
  commands,
  today,
  onOpenTodo,
  onJump,
  onAdd,
  onClose,
}: {
  commands: Command[];
  today: LocalDate;
  onOpenTodo: (todo: Todo) => void;
  onJump: (date: LocalDate) => void;
  onAdd: (text: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const todos =
    useLiveQuery(async (a) => {
      const [dated, undated] = await Promise.all([a.todosBetween("1970-01-01", "2999-12-31"), a.backlog()]);
      return [...dated, ...undated];
    }, []) ?? [];

  const words = plain(query).split(/\s+/).filter(Boolean);
  // ">fri" or "25/12" on its own is a place to go.
  const target = parseQuickAdd(`x ${/^\d{1,2}[/-]\d{1,2}$/.test(query.trim()) ? `>${query.trim()}` : query.trim()}`, [], today);
  const jump = target.title === "x" && target.date ? target.date : null;

  // Open before done, then the closest to today.
  const distance = (t: Todo) => (t.date === null ? 1e15 : Math.abs(Date.parse(t.date) - Date.parse(today)));
  const found = words.length
    ? todos
        .filter((t) => matches(plain(`${t.title} ${t.description ?? ""}`), words))
        .sort((a, b) => Number(a.done) - Number(b.done) || distance(a) - distance(b))
        .slice(0, 30)
    : [];

  type Row = { key: string; section: string; label: string; detail?: string; done?: boolean; run: () => void };
  const rows: Row[] = [
    ...(jump ? [{ key: "jump", section: "Go to", label: longLabel(jump), run: () => onJump(jump) }] : []),
    ...found.map((t) => ({
      key: t.id,
      section: "Todos",
      label: t.title,
      detail: t.date === null ? "Backlog" : t.date.slice(0, 4) === today.slice(0, 4) ? labelOf(t.date) : longLabel(t.date),
      done: t.done,
      run: () => onOpenTodo(t),
    })),
    ...commands
      .filter((c) => matches(plain(`${c.label} ${c.keywords ?? ""}`), words))
      .map((c) => ({ key: c.label, section: "Commands", label: c.label, detail: c.hint, run: c.run })),
    ...(query.trim() && !jump ? [{ key: "add", section: "Add", label: `Add “${query.trim()}”`, detail: "today", run: () => onAdd(query.trim()) }] : []),
  ];
  const active = Math.min(at, rows.length - 1);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active, query]);

  function choose(row: Row | undefined) {
    if (!row) return;
    onClose();
    row.run();
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") return onClose();
    if (e.key === "Enter") {
      e.preventDefault();
      return choose(rows[active]);
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || rows.length === 0) return;
    e.preventDefault();
    setAt((active + step + rows.length) % rows.length);
  }

  return (
    <div className="scrim top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor palette" role="dialog" aria-modal="true" aria-label="Search and commands" onKeyDown={onKeyDown}>
        <input
          aria-label="Search todos and commands"
          placeholder="Search, run a command, or type a date…"
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setAt(0);
          }}
        />
        <ul ref={list} role="listbox" aria-label="Results">
          {rows.map((row, i) => (
            <li
              key={row.key}
              role="option"
              aria-selected={i === active}
              className={`${row.done ? "done" : ""}${i === 0 || rows[i - 1]!.section !== row.section ? " first" : ""}`}
              data-section={row.section}
              onMouseMove={() => setAt(i)}
              onClick={() => choose(row)}
            >
              <span className="label">{row.label}</span>
              {row.detail && <span className="detail">{row.detail}</span>}
            </li>
          ))}
        </ul>
        {rows.length === 0 && <p className="hint">Nothing found.</p>}
      </div>
    </div>
  );
}
