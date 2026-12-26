import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { TodoSession } from "./session.ts";

export const ApiContext = createContext<TodoSession | null>(null);

export function useApi(): TodoSession {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi outside <App>");
  return api;
}

/** Runs `query` now and again after every change event; `deps` re-run it too. */
export function useLiveQuery<T>(query: (api: TodoSession) => Promise<T>, deps: unknown[]): T | undefined {
  const api = useApi();
  const [value, setValue] = useState<T>();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(query, deps);
  useEffect(() => {
    let current = true;
    const refresh = () => void run(api).then((v) => current && setValue(v));
    refresh();
    const off = api.onEvent((e) => e.kind === "changed" && refresh());
    return () => {
      current = false;
      off();
    };
  }, [api, run]);
  return value;
}
