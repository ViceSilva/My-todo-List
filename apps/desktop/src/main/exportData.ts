import type { Category, Series, Todo } from "@todo/core";

// A readable copy of the planner, for safekeeping or pasting elsewhere.

export type ExportFormat = "json" | "markdown";

export interface PlannerData {
  todos: Todo[];
  categories: Category[];
  series: Series[];
}

export function exportText(format: ExportFormat, data: PlannerData, exportedAt: Date): string {
  if (format === "json") return `${JSON.stringify({ exported_at: exportedAt.toISOString(), ...data }, null, 2)}\n`;
  const names = new Map(data.categories.map((c) => [c.id, c.name]));
  const line = (t: Todo) =>
    `- [${t.done ? "x" : " "}] ${t.start_time ? `${t.start_time} ` : ""}${t.title}${t.category_id && names.has(t.category_id) ? ` #${names.get(t.category_id)}` : ""}` +
    (t.description ? `\n${t.description.split("\n").map((l) => `      ${l}`).join("\n")}` : "");
  const groups = new Map<string, Todo[]>();
  for (const t of data.todos) {
    const key = t.date ?? "Backlog";
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  // Dates in order, then the backlog.
  const keys = [...groups.keys()].sort();
  return `# Todo\n\n${keys.map((k) => `## ${k}\n\n${groups.get(k)!.map(line).join("\n")}\n`).join("\n")}`;
}
