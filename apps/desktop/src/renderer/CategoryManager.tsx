import { useEffect, useState, type FormEvent } from "react";
import type { Category } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { usePlanner } from "./context.ts";

// Create, rename, recolor and delete categories. Deleting one leaves its todos uncategorized.

const PALETTE = ["#2f6fde", "#e05a2b", "#1f9d55", "#a24bd6", "#d4a10f", "#d6336c", "#0f8f8f", "#6b7280"];

export function CategoryManager({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  const newColor = color ?? PALETTE[categories.length % PALETTE.length]!;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function add(e: FormEvent) {
    e.preventDefault();
    const text = name.trim();
    if (!text) return;
    void api.createCategory({ name: text, color: newColor });
    setName("");
    setColor(null);
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor categories" role="dialog" aria-modal="true" aria-label="Categories">
        <h2>Categories</h2>
        <ul className="category-list">
          {categories.map((c) => (
            <CategoryRow key={c.id} category={c} />
          ))}
        </ul>
        {categories.length > 0 && <p className="hint">Deleting a category leaves its todos uncategorized.</p>}
        <form className="category-row" onSubmit={add}>
          <input type="color" aria-label="New category color" value={newColor} onChange={(e) => setColor(e.target.value)} />
          <input aria-label="New category name" placeholder="New category" value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" disabled={!name.trim()}>
            Add
          </button>
        </form>
        <div className="actions">
          <span className="spacer" />
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function CategoryRow({ category }: { category: Category }) {
  const api = useApi();
  const { history } = usePlanner();
  const [name, setName] = useState(category.name);
  useEffect(() => setName(category.name), [category.name]);

  function saveName() {
    const text = name.trim();
    if (text && text !== category.name) void api.editCategory(category.id, { name: text });
    else setName(category.name);
  }

  return (
    <li className="category-row">
      <input
        type="color"
        aria-label={`Color of ${category.name}`}
        value={category.color.toLowerCase()}
        onChange={(e) => e.target.value !== category.color.toLowerCase() && void api.editCategory(category.id, { color: e.target.value })}
      />
      <input
        aria-label={`Name of ${category.name}`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <button type="button" className="danger quiet" aria-label={`Delete ${category.name}`} onClick={() => void history.removeCategory(category)}>
        Delete
      </button>
    </li>
  );
}
