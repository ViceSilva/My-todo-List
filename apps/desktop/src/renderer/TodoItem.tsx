import { useCallback, type CSSProperties, type MouseEvent } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { LocalDate, Todo } from "@todo/core";
import { useApi } from "./hooks.ts";
import { usePlanner } from "./context.ts";
import { durationLabel } from "./format.ts";
import { Icon } from "./Icon.tsx";
import { ON_TODO, type DropTarget } from "./planner.ts";

const URL_PATTERN = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/;

/** "# Morning" is a section header and "---" a divider; both are ordinary todos underneath. */
export function kindOf(title: string): "heading" | "divider" | "todo" {
  if (/^\s*-{3,}\s*$/.test(title)) return "divider";
  return /^#{1,3}\s+\S/.test(title) ? "heading" : "todo";
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function TodoItem({ todo, date, state }: { todo: Todo; date: LocalDate | null; state?: "now" | "next" }) {
  const api = useApi();
  const { history, edit, openMenu, colors } = usePlanner();
  const drag = useDraggable({ id: todo.id, data: { todo } });
  const drop = useDroppable({ id: ON_TODO + todo.id, data: { date, before: todo } satisfies DropTarget });
  const ref = useCallback((el: HTMLLIElement | null) => (drag.setNodeRef(el), drop.setNodeRef(el)), [drag.setNodeRef, drop.setNodeRef]);
  // Only todos with a manual order show the "lands above this" line when hovered.
  const manual = date === null || !todo.start_time;
  const color = todo.category_id ? colors.get(todo.category_id) : undefined;
  const kind = kindOf(todo.title);
  const url = URL_PATTERN.exec(todo.title)?.[0];
  const classes = [
    "todo",
    kind !== "todo" && kind,
    todo.done && "done",
    color && "has-cat",
    state,
    drag.isDragging && "dragging",
    drop.isOver && manual && !drag.isDragging && "drop-above",
  ];
  const toggle = () => void history.toggle(todo);

  let text = todo.title;
  if (kind === "heading") text = text.replace(/^#+\s+/, "");
  else if (url && url.length > 28) text = text.replace(url, hostOf(url));

  return (
    <li
      ref={ref}
      className={classes.filter(Boolean).join(" ")}
      style={color ? ({ "--cat": color } as CSSProperties) : undefined}
      data-title={todo.title}
      data-id={todo.id}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        openMenu(todo, e.clientX, e.clientY);
      }}
      {...drag.listeners}
    >
      {/* Headers and dividers aren't things to tick off: clicking one edits it. */}
      <button type="button" className="todo-title" aria-pressed={kind === "todo" ? todo.done : undefined} onClick={kind === "todo" ? toggle : () => edit(todo)}>
        {todo.start_time && date !== null && <time>{todo.start_time} </time>}
        {kind === "divider" ? <span className="rule" aria-label="Divider" /> : <span className="text">{text}</span>}
      </button>
      {kind === "todo" && (todo.duration_min || todo.description || todo.series_id) && (
        <span className="meta">
          {todo.duration_min && <span>{durationLabel(todo.duration_min)}</span>}
          {todo.description && (
            <span title={todo.description} aria-label="Has a note">
              <Icon d="M3.5 4h9M3.5 8h9M3.5 12h5" />
            </span>
          )}
          {todo.series_id && (
            <span title="Repeats" aria-label="Repeats">
              <Icon d="M3 8a5 5 0 0 1 8.5-3.5L13 6M13 2.5V6H9.5M13 8a5 5 0 0 1-8.5 3.5L3 10M3 13.5V10h3.5" />
            </span>
          )}
        </span>
      )}
      {url && (
        <button type="button" className="todo-side todo-link" aria-label={`Open ${hostOf(url)}`} title={url} onClick={() => void api.openExternal(url)}>
          <Icon d="M6 3.5h6.5V10M12 4 4 12" />
        </button>
      )}
      <button type="button" className="todo-side todo-edit" aria-label={`Edit ${todo.title}`} onClick={() => edit(todo)}>
        <Icon d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.4} />
      </button>
    </li>
  );
}
