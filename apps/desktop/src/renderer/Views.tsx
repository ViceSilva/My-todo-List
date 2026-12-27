import { useState, type FormEvent } from "react";
import type { Category } from "@todo/core";
import type { SavedView } from "../shared/settings.ts";
import { useSettings } from "./settings.ts";
import { useEscape } from "./useEscape.ts";
import { Menu, type MenuItem } from "./Menu.tsx";

// Views are named sets of categories, picked from the tabs above the planner. They are kept in
// this computer's settings file; todos and categories themselves are untouched.

export function ViewBar({ categories, onEdit }: { categories: Category[]; onEdit: (view: SavedView | "new") => void }) {
  const { settings, update } = useSettings();
  const { views } = settings;
  const active = views.some((v) => v.id === settings.viewId) ? settings.viewId : null;
  const [menu, setMenu] = useState<{ x: number; y: number; view: SavedView } | null>(null);

  function shift(view: SavedView, by: number) {
    const next = views.filter((v) => v.id !== view.id);
    next.splice(views.indexOf(view) + by, 0, view);
    update({ views: next });
  }

  const items = (view: SavedView): MenuItem[] => [
    { label: "Edit view", run: () => onEdit(view) },
    { label: "Move left", disabled: views[0] === view, run: () => shift(view, -1) },
    { label: "Move right", disabled: views[views.length - 1] === view, run: () => shift(view, 1) },
  ];

  return (
    <div className="view-bar" role="group" aria-label="Views">
      <button type="button" aria-pressed={active === null} title="Everything (Alt+0)" onClick={() => update({ viewId: null })}>
        All
      </button>
      {views.map((view, i) => (
        <button
          key={view.id}
          type="button"
          aria-pressed={active === view.id}
          title={`${i < 9 ? `Alt+${i + 1} · ` : ""}Double-click to edit`}
          onClick={() => update({ viewId: view.id })}
          onDoubleClick={() => onEdit(view)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, view });
          }}
        >
          <span className="dots" aria-hidden="true">
            {categories
              .filter((c) => view.categoryIds.includes(c.id))
              .map((c) => (
                <span key={c.id} className="dot" style={{ background: c.color }} />
              ))}
          </span>
          {view.name}
        </button>
      ))}
      <button type="button" className="new-view" onClick={() => onEdit("new")}>
        + New view
      </button>
      {menu && <Menu x={menu.x} y={menu.y} label={menu.view.name} items={items(menu.view)} onClose={() => setMenu(null)} />}
    </div>
  );
}

export function ViewEditor({ view, categories, onCategories, onClose }: { view: SavedView | null; categories: Category[]; onCategories: () => void; onClose: () => void }) {
  const { settings, update } = useSettings();
  const [name, setName] = useState(view?.name ?? "");
  const [picked, setPicked] = useState(view?.categoryIds ?? []);
  const [uncategorized, setUncategorized] = useState(view?.uncategorized ?? false);
  const [confirming, setConfirming] = useState(false);
  useEscape(onClose);

  // Deleted categories drop out on the next save; the order picked in is kept.
  const categoryIds = picked.filter((id) => categories.some((c) => c.id === id));
  const first = categories.find((c) => c.id === categoryIds[0]);
  const valid = name.trim() !== "" && (categoryIds.length > 0 || uncategorized);

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const saved = { id: view?.id ?? crypto.randomUUID(), name: name.trim(), categoryIds, uncategorized };
    update({ views: view ? settings.views.map((v) => (v.id === view.id ? saved : v)) : [...settings.views, saved], viewId: saved.id });
    onClose();
  }

  function remove() {
    if (!confirming) return setConfirming(true);
    update({ views: settings.views.filter((v) => v.id !== view!.id), viewId: settings.viewId === view!.id ? null : settings.viewId });
    onClose();
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="editor view-editor" role="dialog" aria-modal="true" aria-label={view ? "Edit view" : "New view"} onSubmit={save}>
        <h2>{view ? "Edit view" : "New view"}</h2>
        <input aria-label="View name" placeholder="Name, e.g. Personal" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        <fieldset className="view-categories">
          <legend>Show these categories</legend>
          {categories.map((c) => (
            <label key={c.id}>
              <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((id) => id !== c.id))} />
              <span className="dot" style={{ background: c.color }} />
              {c.name}
            </label>
          ))}
          <label>
            <input type="checkbox" checked={uncategorized} onChange={(e) => setUncategorized(e.target.checked)} />
            Todos with no category
          </label>
        </fieldset>
        {categories.length === 0 ? (
          <button type="button" className="quiet" onClick={onCategories}>
            Create categories first
          </button>
        ) : (
          first && !uncategorized && <p className="hint">New todos added in this view get “{first.name}”.</p>
        )}
        <div className="actions">
          {view && (
            <button type="button" className="danger quiet" onClick={remove}>
              {confirming ? "Really delete view?" : "Delete view"}
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="quiet" onClick={onClose}>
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
