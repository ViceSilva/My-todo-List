// Keyboard shortcuts copied from TeuxDeux (Tab 1.md > Keyboard shortcuts).

export type ShortcutAction = "prev" | "next" | "prevWeek" | "nextWeek" | "today" | "help";

export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "[", action: "Previous chunk of the current view" },
  { keys: "]", action: "Next chunk of the current view" },
  { keys: "Ctrl + [", action: "Back one week, in any view" },
  { keys: "Ctrl + ]", action: "Forward one week, in any view" },
  { keys: "Ctrl + Shift + H", action: "Jump back to the chunk containing today" },
  { keys: "Ctrl + Shift + ?", action: "Show this help panel" },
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
