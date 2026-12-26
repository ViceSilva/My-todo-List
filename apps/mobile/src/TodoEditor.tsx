import { useState } from "react";
import { Text, View } from "react-native";
import { LocalDateSchema, endKey, type OverdueBehavior, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { DateField, Btn, Field, Hint, Input, Row, Select, Sheet, TimeField } from "./ui.tsx";
import { useTheme } from "./theme.ts";

type Draft = {
  title: string;
  description: string;
  start_time: string;
  duration_min: string;
  category_id: string;
  overdue_behavior: OverdueBehavior;
  date: string;
};

const draftOf = (t: Todo): Draft => ({
  title: t.title,
  description: t.description ?? "",
  start_time: t.start_time ?? "",
  duration_min: t.duration_min?.toString() ?? "",
  category_id: t.category_id ?? "",
  overdue_behavior: t.overdue_behavior,
  date: t.date ?? "",
});

/** The draft as todo fields; empty optional inputs mean "none" (the date is handled apart: it is a move). */
function fieldsOf(d: Draft) {
  const minutes = Number.parseInt(d.duration_min, 10);
  return {
    title: d.title.trim(),
    description: d.description.trim() || null,
    start_time: d.start_time || null,
    duration_min: minutes > 0 ? minutes : null,
    category_id: d.category_id || null,
    overdue_behavior: d.overdue_behavior,
  };
}

/**
 * Edits every field of one todo and saves only the fields that changed, so a series instance
 * records overrides just for what the user touched. Instance titles belong to the series.
 * The day field moves the todo (clear it to send the todo to the backlog); up/down reorder it.
 */
export function TodoEditor({ todo, day, canMove, onMove, onClose }: {
  todo: Todo; day: string; canMove: { up: boolean; down: boolean }; onMove: (dir: -1 | 1) => void; onClose: () => void;
}) {
  const api = useApi();
  const { c } = useTheme();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [draft, setDraft] = useState(() => draftOf(todo));
  const isInstance = todo.series_id !== null;
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function save() {
    const before = fieldsOf(draftOf(todo));
    const after = fieldsOf(draft);
    const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => v !== before[k as keyof typeof before]));
    if (isInstance) delete changed["title"];
    if (Object.keys(changed).length > 0) void api.editTodo(todo.id, changed);
    const date = draft.date === "" ? null : LocalDateSchema.parse(draft.date);
    if (date !== todo.date) {
      const column = date === null ? await api.backlog() : await api.todosBetween(date, date);
      void api.moveTodo(todo.id, { date, sort_key: endKey(column, date !== null) });
    }
    onClose();
  }

  return (
    <Sheet title="Edit todo" onClose={onClose}>
      <Field label="Title">
        <Input value={draft.title} onChangeText={set("title")} editable={!isInstance} autoFocus={!isInstance} />
      </Field>
      {isInstance && <Hint>The title comes from the series.</Hint>}
      <Field label="Description">
        <Input value={draft.description} onChangeText={set("description")} multiline numberOfLines={3} style={{ minHeight: 76, textAlignVertical: "top" }} />
      </Field>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Day">
            <DateField label="Day" value={draft.date} onChange={set("date")} empty="Backlog" clearable />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="Start time">
            <TimeField label="Start time" value={draft.start_time} onChange={set("start_time")} />
          </Field>
        </View>
      </Row>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Duration (min)">
            <Input keyboardType="number-pad" value={draft.duration_min} onChangeText={(v) => set("duration_min")(v.replace(/\D/g, ""))} />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="If not done">
            <Select<OverdueBehavior>
              label="If not done"
              value={draft.overdue_behavior}
              options={[{ value: "move_forward", label: "Move forward" }, { value: "stay", label: "Stay" }]}
              onChange={set("overdue_behavior")}
            />
          </Field>
        </View>
      </Row>
      <Field label="Category">
        <Select
          label="Category"
          value={draft.category_id}
          options={[{ value: "", label: "None" }, ...categories.map((x) => ({ value: x.id, label: x.name }))]}
          onChange={set("category_id")}
        />
      </Field>
      {(canMove.up || canMove.down) && (
        <Row>
          <Text style={{ color: c.muted, fontSize: 12, flex: 1 }}>Order in its list</Text>
          <Btn label="↑ Up" kind="quiet" disabled={!canMove.up} onPress={() => onMove(-1)} />
          <Btn label="↓ Down" kind="quiet" disabled={!canMove.down} onPress={() => onMove(1)} />
        </Row>
      )}
      <Row style={{ marginTop: 6 }}>
        <Btn label="Delete" kind="danger" onPress={() => (void api.deleteTodo(todo.id), onClose())} />
        <View style={{ flex: 1 }} />
        <Btn label="Cancel" onPress={onClose} />
        <Btn label="Save" kind="primary" disabled={!draft.title.trim()} onPress={() => void save()} />
      </Row>
    </Sheet>
  );
}
