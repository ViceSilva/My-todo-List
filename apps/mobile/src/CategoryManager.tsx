import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import type { Category } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useTheme } from "./theme.ts";
import { Btn, Hint, Input, Row, Sheet } from "./ui.tsx";

// Create, rename, recolor and delete categories. Deleting one leaves its todos uncategorized.

const PALETTE = ["#2f6fde", "#e05a2b", "#1f9d55", "#a24bd6", "#d4a10f", "#d6336c", "#0f8f8f", "#6b7280"];

function Swatches({ value, onPick, label }: { value: string; onPick: (color: string) => void; label: string }) {
  const { c } = useTheme();
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
      {PALETTE.map((p) => (
        <Pressable key={p} accessibilityRole="button" accessibilityLabel={p} accessibilityState={{ selected: p === value.toLowerCase() }} onPress={() => onPick(p)} hitSlop={6}
          style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p, borderWidth: 2, borderColor: p === value.toLowerCase() ? c.text : "transparent" }} />
      ))}
    </View>
  );
}

export function CategoryManager({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  const newColor = color ?? PALETTE[categories.length % PALETTE.length]!;

  function add() {
    const text = name.trim();
    if (!text) return;
    void api.createCategory({ name: text, color: newColor });
    setName("");
    setColor(null);
  }

  return (
    <Sheet title="Categories" onClose={onClose}>
      {categories.map((cat) => (
        <CategoryRow key={cat.id} category={cat} />
      ))}
      {categories.length > 0 && <Hint>Deleting a category leaves its todos uncategorized.</Hint>}
      <Input accessibilityLabel="New category name" placeholder="New category" value={name} onChangeText={setName} onSubmitEditing={add} />
      <Swatches label="New category color" value={newColor} onPick={setColor} />
      <Row>
        <Btn label="Add" disabled={!name.trim()} onPress={add} />
        <View style={{ flex: 1 }} />
        <Btn label="Done" kind="primary" onPress={onClose} />
      </Row>
    </Sheet>
  );
}

function CategoryRow({ category }: { category: Category }) {
  const api = useApi();
  const { c } = useTheme();
  const [name, setName] = useState(category.name);
  const [picking, setPicking] = useState(false);
  useEffect(() => setName(category.name), [category.name]);

  function saveName() {
    const text = name.trim();
    if (text && text !== category.name) void api.editCategory(category.id, { name: text });
    else setName(category.name);
  }

  return (
    <View style={{ gap: 10, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Row>
        <Pressable accessibilityRole="button" accessibilityLabel={`Color of ${category.name}`} onPress={() => setPicking(!picking)} hitSlop={8}
          style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: category.color }} />
        <Input accessibilityLabel={`Name of ${category.name}`} value={name} onChangeText={setName} onBlur={saveName} onSubmitEditing={saveName} style={{ flex: 1 }} />
        <Btn label="Delete" kind="danger" accessibilityLabel={`Delete ${category.name}`} onPress={() => void api.deleteCategory(category.id)} />
      </Row>
      {picking && <Swatches label={`Colors for ${category.name}`} value={category.color} onPick={(color) => (color !== category.color.toLowerCase() && void api.editCategory(category.id, { color }), setPicking(false))} />}
    </View>
  );
}
