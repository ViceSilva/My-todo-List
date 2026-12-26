import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { addDays, weekStart, type LocalDate } from "@todo/core";
import { useLiveQuery } from "./hooks.ts";
import { longLabel, monthLabel } from "./format.ts";
import { Icon } from "./Icon.tsx";

// A small month to jump to any date; a dot marks days with something left to do.

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

/** The same day of the month `by` months away, or that month's last day. */
function addMonths(date: LocalDate, by: number): LocalDate {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + by + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + by, Math.min(d, last))).toISOString().slice(0, 10);
}

export function Calendar({ selected, today, onPick, onClose }: { selected: LocalDate; today: LocalDate; onPick: (d: LocalDate) => void; onClose: () => void }) {
  const [cursor, setCursor] = useState(selected);
  const grid = useRef<HTMLDivElement>(null);
  const month = cursor.slice(0, 7);
  const first = weekStart(`${month}-01`);
  // Six weeks hold any month.
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const busy = new Set(
    useLiveQuery(async (a) => (await a.todosBetween(first, cells[41]!)).filter((t) => !t.done).map((t) => t.date!), [first]) ?? [],
  );

  useEffect(() => {
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${cursor}"]`)?.focus();
  }, [cursor]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") return onClose();
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const months = { PageUp: -1, PageDown: 1 }[e.key];
    if (days === undefined && months === undefined) return;
    e.preventDefault();
    setCursor(days !== undefined ? addDays(cursor, days) : addMonths(cursor, months!));
  }

  return (
    <div className="scrim top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor calendar" role="dialog" aria-modal="true" aria-label="Go to date" onKeyDown={onKeyDown}>
        <header>
          <button type="button" className="quiet" aria-label="Previous month" onClick={() => setCursor(addMonths(cursor, -1))}>
            <Icon d="M10 3.5 5.5 8l4.5 4.5" />
          </button>
          <h2>{monthLabel(cursor)}</h2>
          <button type="button" className="quiet" aria-label="Next month" onClick={() => setCursor(addMonths(cursor, 1))}>
            <Icon d="M6 3.5 10.5 8 6 12.5" />
          </button>
        </header>
        <div ref={grid} className="month">
          {DAYS.map((d) => (
            <span key={d} className="head">
              {d}
            </span>
          ))}
          {cells.map((d) => (
            <button
              key={d}
              type="button"
              data-date={d}
              tabIndex={d === cursor ? 0 : -1}
              aria-label={longLabel(d)}
              className={[d.slice(0, 7) !== month && "outside", d === today && "today", d === selected && "selected", busy.has(d) && "busy"].filter(Boolean).join(" ")}
              onClick={() => onPick(d)}
            >
              {Number(d.slice(8))}
            </button>
          ))}
        </div>
        <div className="actions">
          <button type="button" onClick={() => onPick(today)}>
            Today
          </button>
          <span className="spacer" />
          <button type="button" className="quiet" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
