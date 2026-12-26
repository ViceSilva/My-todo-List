import { Pressable, Text } from "react-native";
import type { Category } from "@todo/core";
import { useSettings, type Theme } from "./settings.ts";
import { useTheme } from "./theme.ts";
import { Field, Select, Sheet } from "./ui.tsx";

type Panel = "categories" | "series" | "tokens";

/** What the desktop spreads over its toolbar and top bar, in one sheet. */
export function Menu({ email, categories, onClose, onOpen, onSignOut }: {
  email: string; categories: Category[]; onClose: () => void; onOpen: (p: Panel) => void; onSignOut: () => void;
}) {
  const { c } = useTheme();
  const { settings, update } = useSettings();
  const item = (label: string, onPress: () => void, color = c.text) => (
    <Pressable key={label} accessibilityRole="button" onPress={onPress} android_ripple={{ color: c.press }} style={{ minHeight: 48, justifyContent: "center", borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Text style={{ color, fontSize: 16 }}>{label}</Text>
    </Pressable>
  );
  const filter = settings.categoryId !== null && categories.some((x) => x.id === settings.categoryId) ? settings.categoryId : "";
  return (
    <Sheet onClose={onClose}>
      <Text style={{ color: c.muted, fontSize: 12 }}>{email}</Text>
      <Field label="Category filter">
        <Select
          label="Category filter"
          value={filter}
          options={[{ value: "", label: "All categories" }, ...categories.map((x) => ({ value: x.id, label: x.name }))]}
          onChange={(v) => update({ categoryId: v || null })}
        />
      </Field>
      {item("Series", () => onOpen("series"))}
      {item("Categories", () => onOpen("categories"))}
      {item(settings.hideDone ? "Show done" : "Hide done", () => (update({ hideDone: !settings.hideDone }), onClose()))}
      <Field label="Theme">
        <Select<Theme>
          label="Theme"
          value={settings.theme}
          options={[{ value: "system", label: "System theme" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
          onChange={(theme) => update({ theme })}
        />
      </Field>
      {item("MCP tokens", () => onOpen("tokens"))}
      {item("Sign out", onSignOut, c.danger)}
    </Sheet>
  );
}
