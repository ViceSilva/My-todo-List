import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { biweeklyAnchor, dayOfWeek, today, type LocalDate, type OverdueBehavior, type RuleType, type Series } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useTheme } from "./theme.ts";
import { Btn, DateField, Field, Hint, Input, Row, Select, Sheet, TimeField } from "./ui.tsx";

// The series list and the editor for all five rule types.

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
type Ordinal = 1 | 2 | 3 | 4 | -1;
const ORDINALS: { value: Ordinal; label: string }[] = [
  { value: 1, label: "1st" }, { value: 2, label: "2nd" }, { value: 3, label: "3rd" }, { value: 4, label: "4th" }, { value: -1, label: "Last" },
];
const RULES: { value: RuleType; label: string }[] = [
  { value: "daily", label: "Every day" },
  { value: "workdays", label: "Workdays (Mon–Fri)" },
  { value: "weekdays", label: "Chosen weekdays" },
  { value: "biweekly", label: "Every other week" },
  { value: "monthly", label: "Monthly" },
];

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

/** The draft as series fields; an untouched biweekly rule keeps its stored anchor. */
function fieldsOf(d: Draft, original: Series | null) {
  const minutes = Number.parseInt(d.duration_min, 10);
  const single = d.rule_type === "biweekly" || d.rule_type === "monthly";
  const sameBiweekly = original?.rule_type === "biweekly" && d.rule_type === "biweekly" && original.weekdays[0] === d.day && original.start_date === d.start_date;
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
    anchor_week: d.rule_type !== "biweekly" ? null : sameBiweekly ? original.anchor_week : biweeklyAnchor(d.start_date, d.day),
    start_date: d.start_date,
  };
}

/** "Mon, Wed", "Every other Thu", "Last Fri of the month"… */
export function describeRule(s: Pick<Series, "rule_type" | "weekdays" | "monthly_ordinal">): string {
  const day = (n: number | undefined) => (n ? DAYS[n - 1] : "?");
  switch (s.rule_type) {
    case "daily": return "Every day";
    case "workdays": return "Mon–Fri";
    case "weekdays": return [...s.weekdays].sort().map(day).join(", ");
    case "biweekly": return `Every other ${day(s.weekdays[0])}`;
    case "monthly": return `${ORDINALS.find((o) => o.value === s.monthly_ordinal)?.label ?? "?"} ${day(s.weekdays[0])} of the month`;
  }
}

/** Lists every series; opens the editor to create, edit or delete one. */
export function SeriesManager({ onClose }: { onClose: () => void }) {
  const { c } = useTheme();
  const all = useLiveQuery((a) => a.series(), []) ?? [];
  const [editing, setEditing] = useState<Series | "new" | null>(null);
  const live = all.filter((s) => s.deleted_at === null).sort((a, b) => a.title.localeCompare(b.title));
  return (
    <>
      <Sheet title="Series" onClose={onClose}>
        {live.length === 0 && <Hint>No recurring series yet.</Hint>}
        {live.map((s) => (
          <Pressable key={s.id} accessibilityRole="button" accessibilityLabel={`Edit ${s.title}`} onPress={() => setEditing(s)} android_ripple={{ color: c.press }} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <Text style={{ color: c.text, fontSize: 16 }}>{s.title}</Text>
            <Text style={{ color: c.muted, fontSize: 12 }}>{describeRule(s)}</Text>
          </Pressable>
        ))}
        <Row>
          <Btn label="New series" onPress={() => setEditing("new")} />
          <View style={{ flex: 1 }} />
          <Btn label="Done" kind="primary" onPress={onClose} />
        </Row>
      </Sheet>
      {editing && <SeriesEditor key={editing === "new" ? "new" : editing.id} series={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/** Creates a series (`series` null) or edits one, sending only the changed fields. */
export function SeriesEditor({ series, onClose }: { series: Series | null; onClose: () => void }) {
  const api = useApi();
  const { c } = useTheme();
  const categories = useLiveQuery((a) => a.categories(), []) ?? [];
  const [draft, setDraft] = useState(() => draftOf(series));
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const toggleDay = (day: number) => set("weekdays")(draft.weekdays.includes(day) ? draft.weekdays.filter((d) => d !== day) : [...draft.weekdays, day]);
  const valid = draft.title.trim() !== "" && draft.start_date !== "" && (draft.rule_type !== "weekdays" || draft.weekdays.length > 0);

  function save() {
    if (!valid) return;
    const after = fieldsOf(draft, series);
    if (!series) {
      void api.createSeries(after);
    } else {
      const before = fieldsOf(draftOf(series), series);
      const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(before[k as keyof typeof before])));
      if (Object.keys(changed).length > 0) void api.editSeries(series.id, changed);
    }
    onClose();
  }

  const single = draft.rule_type === "biweekly" || draft.rule_type === "monthly";
  return (
    <Sheet title={series ? "Edit series" : "New series"} onClose={onClose} nested>
      <Field label="Title">
        <Input value={draft.title} onChangeText={set("title")} autoFocus={!series} />
      </Field>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Repeats">
            <Select<RuleType> label="Repeats" value={draft.rule_type} options={RULES} onChange={set("rule_type")} />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="Starts">
            <DateField label="Starts" value={draft.start_date} onChange={set("start_date")} />
          </Field>
        </View>
      </Row>
      {draft.rule_type === "weekdays" && (
        <Field label="On">
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {DAYS.map((name, i) => {
              const on = draft.weekdays.includes(i + 1);
              return (
                <Pressable key={name} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggleDay(i + 1)} style={{ minWidth: 48, minHeight: 40, alignItems: "center", justifyContent: "center", borderRadius: 6, borderWidth: 1, borderColor: on ? c.accent : c.fieldBorder, backgroundColor: on ? c.accent : "transparent" }}>
                  <Text style={{ color: on ? c.accentText : c.text, fontSize: 14 }}>{name}</Text>
                </Pressable>
              );
            })}
          </View>
        </Field>
      )}
      {single && (
        <Row>
          {draft.rule_type === "monthly" && (
            <View style={{ flex: 1 }}>
              <Field label="Which">
                <Select<Ordinal> label="Which" value={draft.ordinal} options={ORDINALS} onChange={set("ordinal")} />
              </Field>
            </View>
          )}
          <View style={{ flex: 1 }}>
            <Field label="On">
              <Select<number> label="On" value={draft.day} options={DAY_NAMES.map((label, i) => ({ value: i + 1, label }))} onChange={set("day")} />
            </Field>
          </View>
        </Row>
      )}
      {draft.rule_type === "biweekly" && <Hint>The week of the first one counts as week 1.</Hint>}
      <Field label="Description">
        <Input value={draft.description} onChangeText={set("description")} multiline numberOfLines={2} style={{ minHeight: 60, textAlignVertical: "top" }} />
      </Field>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Start time">
            <TimeField label="Start time" value={draft.start_time} onChange={set("start_time")} />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="Duration (min)">
            <Input keyboardType="number-pad" value={draft.duration_min} onChangeText={(v) => set("duration_min")(v.replace(/\D/g, ""))} />
          </Field>
        </View>
      </Row>
      <Row>
        <View style={{ flex: 1 }}>
          <Field label="Category">
            <Select label="Category" value={draft.category_id} options={[{ value: "", label: "None" }, ...categories.map((x) => ({ value: x.id, label: x.name }))]} onChange={set("category_id")} />
          </Field>
        </View>
        <View style={{ flex: 1 }}>
          <Field label="If not done">
            <Select<OverdueBehavior> label="If not done" value={draft.overdue_behavior} options={[{ value: "stay", label: "Stay" }, { value: "move_forward", label: "Move forward" }]} onChange={set("overdue_behavior")} />
          </Field>
        </View>
      </Row>
      <Row style={{ marginTop: 6 }}>
        {series && <Btn label="Delete series" kind="danger" onPress={() => (void api.deleteSeries(series.id), onClose())} />}
        <View style={{ flex: 1 }} />
        <Btn label="Cancel" onPress={onClose} />
        <Btn label="Save" kind="primary" disabled={!valid} onPress={save} />
      </Row>
    </Sheet>
  );
}
