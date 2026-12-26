import { createContext, useContext } from "react";
import type { LocalDate, Todo } from "@todo/core";
import type { History } from "./history.ts";

/** What the planner offers its columns, items and dialogs. */
export interface PlannerActions {
  history: History;
  today: LocalDate;
  /** Chile wall clock, `HH:MM`. */
  time: string;
  colors: Map<string, string>;
  edit: (todo: Todo) => void;
  openMenu: (todo: Todo, x: number, y: number) => void;
  openDayMenu: (date: LocalDate, x: number, y: number) => void;
  openDay: (date: LocalDate) => void;
  /** Adds what was typed or pasted into the column for `date` (null = backlog). */
  add: (texts: string[], date: LocalDate | null) => void;
}

export const PlannerContext = createContext<PlannerActions | null>(null);

export function usePlanner(): PlannerActions {
  const planner = useContext(PlannerContext);
  if (!planner) throw new Error("usePlanner outside <Planner>");
  return planner;
}
