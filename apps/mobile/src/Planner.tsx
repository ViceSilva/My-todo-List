import { useCallback, useMemo, useRef, useState } from "react";
import { PanResponder, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { addDays, today, type LocalDate, type Todo } from "@todo/core";
import { useApi, useLiveQuery } from "./hooks.ts";
import { useSettings } from "./settings.ts";
import { endKey, orderBacklog, orderDay, planDrop, shown } from "./planner.ts";
import { useTheme } from "./theme.ts";
import { Input } from "./ui.tsx";
import { TodoEditor } from "./TodoEditor.tsx";
import { Menu } from "./Menu.tsx";
import { CategoryManager } from "./CategoryManager.tsx";
import { SeriesManager } from "./SeriesEditor.tsx";
import { TokenManager } from "./TokenManager.tsx";

// The day view: one day's todos, the collapsible backlog below, a day header with arrows.
// Swipe sideways or use the arrows to change day. Ordering and move placement are core's planner.

const WEEKDAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" });
const DATE = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const utc = (d: LocalDate) => new Date(`${d}T00:00:00Z`);

type Panel = "menu" | "categories" | "series" | "tokens";

export function Planner({ email, serverUrl, onSignOut }: { email: string; serverUrl: string; onSignOut: () => void }) {
  const api = useApi();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { settings, update } = useSettings();
  const now = today(new Date());
  const day = settings.date ?? now;
  const categories = useLiveQuery((a) => a.categories(), []);
  // A saved filter on a category that has since been deleted shows everything.
  const filter = settings.categoryId !== null && (categories === undefined || categories.some((x) => x.id === settings.categoryId)) ? settings.categoryId : undefined;
  const todos = orderDay(useLiveQuery((a) => a.todosBetween(day, day, filter ?? undefined), [day, filter]) ?? []);
  const backlog = orderBacklog(useLiveQuery((a) => a.backlog(filter ?? undefined), [filter]) ?? []);
  const colors = useMemo(() => new Map((categories ?? []).map((x) => [x.id, x.color])), [categories]);

  const [editing, setEditing] = useState<Todo | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const [panel, setPanel] = useState<Panel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const go = (date: LocalDate) => update({ date: date === now ? null : date });
  const goRef = useRef(go);
  goRef.current = go;
  const dayRef = useRef(day);
  dayRef.current = day;
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
        onPanResponderRelease: (_e, g) => {
          if (Math.abs(g.dx) > 70) goRef.current(addDays(dayRef.current, g.dx < 0 ? 1 : -1));
        },
      }),
    [],
  );

  const when = day < now ? "past" : day === now ? "today" : "future";
  const ink = when === "today" ? c.accent : when === "past" ? c.done : c.text;

  /** Moves `todo` one step up or down its column's manual order. */
  async function reorder(todo: Todo, dir: -1 | 1) {
    const column = todo.date === null ? backlog : todos;
    const manual = todo.date === null ? column : column.filter((t) => !t.start_time);
    const i = manual.findIndex((t) => t.id === todo.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= manual.length) return;
    const before = dir === -1 ? manual[j]! : (manual[j + 1] ?? null);
    const move = planDrop(todo, { date: todo.date, before }, column);
    if (!move) return;
    const { rekey, ...to } = move;
    try {
      for (const r of rekey) await api.moveTodo(r.id, { sort_key: r.sort_key });
      await api.moveTodo(todo.id, to);
      setError(null);
    } catch (err) {
      setError(`Couldn't move "${todo.title}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function refresh() {
    setRefreshing(true);
    try {
      await api.sync();
      setError(null);
    } catch {
      setError("Can't reach the server. Your changes are saved and will sync later.");
    }
    setRefreshing(false);
  }

  const reorderable = (t: Todo) => {
    const manual = t.date === null ? backlog : todos.filter((x) => !x.start_time);
    const i = manual.findIndex((x) => x.id === t.id);
    return { up: i > 0, down: i >= 0 && i < manual.length - 1 };
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingTop: 4 }}>
        <IconBtn label="Previous day" glyph="‹" onPress={() => go(addDays(day, -1))} />
        <Pressable accessibilityRole="button" accessibilityLabel="Go to today" onPress={() => go(now)} style={{ flex: 1, alignItems: "center", paddingVertical: 6 }}>
          <Text style={{ color: ink, fontSize: 17, fontWeight: "600", letterSpacing: 2, textTransform: "uppercase" }}>{WEEKDAY.format(utc(day))}</Text>
          <Text style={{ color: when === "future" ? c.muted : ink === c.text ? c.muted : ink, fontSize: 12, fontVariant: ["tabular-nums"] }}>{DATE.format(utc(day))}</Text>
        </Pressable>
        <IconBtn label="Next day" glyph="›" onPress={() => go(addDays(day, 1))} />
        <IconBtn label="Menu" glyph="⋯" onPress={() => setPanel("menu")} />
      </View>
      <View style={{ height: 2, marginHorizontal: 20, backgroundColor: when === "today" ? c.accent : when === "past" ? c.faint : c.text }} />

      {settings.categoryId !== null && filter !== undefined && (
        <Pressable accessibilityRole="button" onPress={() => update({ categoryId: null })} style={{ paddingHorizontal: 20, paddingTop: 8 }}>
          <Text style={{ color: c.muted, fontSize: 12 }}>
            Showing {categories?.find((x) => x.id === filter)?.name} only · tap to show all
          </Text>
        </Pressable>
      )}
      {error && (
        <Pressable onPress={() => setError(null)} style={{ marginTop: 8, paddingHorizontal: 20, paddingVertical: 8, backgroundColor: c.dangerBg }}>
          <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 13 }}>{error}</Text>
        </Pressable>
      )}

      <ScrollView
        {...swipe.panHandlers}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} colors={[c.accent]} progressBackgroundColor={c.surface} />}
        contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 6, paddingBottom: insets.bottom + 24, flexGrow: 1 }}
      >
        <TodoList todos={shown(todos, settings.hideDone)} date={day} past={when === "past"} colors={colors} onEdit={setEditing} />
        <AddTodo date={day} column={todos} />

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: settings.backlogOpen }}
          onPress={() => update({ backlogOpen: !settings.backlogOpen })}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.border }}
        >
          <Text style={{ color: c.muted, fontSize: 13, width: 14 }}>{settings.backlogOpen ? "▾" : "▸"}</Text>
          <Text style={{ color: c.text, fontSize: 12, fontWeight: "600", letterSpacing: 1.6, textTransform: "uppercase" }}>Backlog</Text>
          <Text style={{ color: c.muted, fontSize: 12 }}>{shown(backlog, settings.hideDone).length || ""}</Text>
        </Pressable>
        {settings.backlogOpen && (
          <>
            <TodoList todos={shown(backlog, settings.hideDone)} date={null} past={false} colors={colors} onEdit={setEditing} />
            <AddTodo date={null} column={backlog} />
          </>
        )}
      </ScrollView>

      {editing && (
        <TodoEditor
          key={editing.id}
          todo={editing}
          day={day}
          canMove={reorderable(editing)}
          onMove={(dir) => void reorder(editing, dir)}
          onClose={closeEditor}
        />
      )}
      {panel === "menu" && (
        <Menu
          email={email}
          categories={categories ?? []}
          onClose={closePanel}
          onOpen={(p) => setPanel(p)}
          onSignOut={() => (closePanel(), onSignOut())}
        />
      )}
      {panel === "categories" && <CategoryManager onClose={closePanel} />}
      {panel === "series" && <SeriesManager onClose={closePanel} />}
      {panel === "tokens" && <TokenManager serverUrl={serverUrl} onClose={closePanel} />}
    </View>
  );
}

function IconBtn({ label, glyph, onPress }: { label: string; glyph: string; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} android_ripple={{ color: c.press, borderless: true, radius: 22 }} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: c.muted, fontSize: 26, lineHeight: 30 }}>{glyph}</Text>
    </Pressable>
  );
}

function TodoList({ todos, date, past, colors, onEdit }: { todos: Todo[]; date: LocalDate | null; past: boolean; colors: Map<string, string>; onEdit: (t: Todo) => void }) {
  return (
    <View>
      {todos.map((t) => (
        <TodoItem key={t.id} todo={t} showTime={date !== null} past={past} color={t.category_id ? colors.get(t.category_id) : undefined} onEdit={onEdit} />
      ))}
    </View>
  );
}

/** Tap toggles done; the ⋯ button or a long press opens the editor. */
function TodoItem({ todo, showTime, past, color, onEdit }: { todo: Todo; showTime: boolean; past: boolean; color: string | undefined; onEdit: (t: Todo) => void }) {
  const api = useApi();
  const { c } = useTheme();
  const ink = todo.done ? c.done : past ? c.muted : c.text;
  return (
    <View style={{ flexDirection: "row", alignItems: "stretch", borderBottomWidth: 1, borderBottomColor: c.line }}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: todo.done }}
        accessibilityLabel={todo.title}
        onPress={() => void api.toggleDone(todo.id)}
        onLongPress={() => onEdit(todo)}
        android_ripple={{ color: c.press }}
        style={{ flex: 1, minHeight: 48, paddingVertical: 12, paddingLeft: 11, paddingRight: 4, justifyContent: "center", borderLeftWidth: 3, borderLeftColor: color ?? "transparent" }}
      >
        <Text style={{ color: ink, fontSize: 16, lineHeight: 22, textDecorationLine: todo.done ? "line-through" : "none" }}>
          {todo.start_time && showTime ? <Text style={{ color: todo.done ? c.done : c.muted, fontSize: 13 }}>{todo.start_time} </Text> : null}
          {todo.title}
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${todo.title}`} onPress={() => onEdit(todo)} android_ripple={{ color: c.press }} style={{ width: 44, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color: c.muted, fontSize: 20 }}>⋯</Text>
      </Pressable>
    </View>
  );
}

/** Inline input at the end of a column; submitting adds at the end of its manual order. */
function AddTodo({ date, column }: { date: LocalDate | null; column: Todo[] }) {
  const api = useApi();
  const { c } = useTheme();
  const [title, setTitle] = useState("");
  function submit() {
    const text = title.trim();
    if (!text) return;
    setTitle("");
    void api.createTodo({ title: text, date, sort_key: endKey(column, date !== null) });
  }
  return (
    <Input
      accessibilityLabel={date === null ? "New backlog todo" : "New todo"}
      placeholder="+"
      value={title}
      onChangeText={setTitle}
      onSubmitEditing={submit}
      blurOnSubmit={false}
      returnKeyType="done"
      style={{ borderWidth: 0, borderBottomWidth: 1, borderBottomColor: title ? c.muted : "transparent", borderRadius: 0, backgroundColor: "transparent", paddingLeft: 14 }}
    />
  );
}
