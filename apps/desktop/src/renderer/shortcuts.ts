// Keyboard shortcuts copied from TeuxDeux (Tab 1.md > Keyboard shortcuts).

export type ShortcutAction = "prev" | "next" | "prevWeek" | "nextWeek" | "today" | "help";

export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "[", action: "Previous chunk of the current view" },
  { keys: "]", action: "Next chunk of the current view" },
  { keys: "Ctrl + [", action: "Back one week, in any view" },
  { keys: "Ctrl + ]", action: "Forward one week, in any view" },
  { keys: "Ctrl + Shift + H", action: "Jump back to the chunk containing today" },
  { keys: "Ctrl + Shift + ?", action: "Show this help panel" },
  { keys: "Ctrl + K", action: "Search and commands (also / and Ctrl + Shift + F)" },
  { keys: "Ctrl + Z", action: "Undo" },
  { keys: "Ctrl + Shift + Z", action: "Redo" },
  { keys: "N", action: "New todo (today)" },
  { keys: "1 / 2 / 3", action: "Week, workweek, day" },
  { keys: "Alt + 1…9", action: "Switch view (Alt + 0 shows everything)" },
  { keys: "G", action: "Go to a date" },
  { keys: "R", action: "Week review" },
  { keys: "Arrows / H J K L", action: "Move between todos" },
  { keys: "Space", action: "Done or not done" },
  { keys: "Enter / E", action: "Edit" },
  { keys: "Shift + Arrows", action: "Move the todo to another day or position" },
  { keys: "T / M / B", action: "Send to today, tomorrow, backlog" },
  { keys: "D", action: "Duplicate" },
  { keys: "F", action: "Focus timer" },
  { keys: "Del", action: "Delete (Ctrl + Z brings it back)" },
];

type Key = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** The action for a keydown, by key or (for other keyboard layouts) physical key. */
export function shortcutFor(e: Key): ShortcutAction | null {
  if (e.altKey || e.metaKey) return null;
  const left = e.key === "[" || e.code === "BracketLeft";
  const right = e.key === "]" || e.code === "BracketRight";
  if (!e.shiftKey && (left || right)) {
    if (e.ctrlKey) return left ? "prevWeek" : "nextWeek";
    return left ? "prev" : "next";
  }
  if (e.ctrlKey && e.shiftKey) {
    if (e.key.toLowerCase() === "h" || e.code === "KeyH") return "today";
    if (e.key === "?" || e.code === "Slash") return "help";
  }
  return null;
}

/** Shortcuts apply only when no text field is focused. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}
