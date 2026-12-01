import { createRoot } from "react-dom/client";
import type { Bridge } from "../shared/api.ts";
import { App } from "./App.tsx";
import "./styles.css";

declare global {
  interface Window {
    todo: Bridge;
  }
}

createRoot(document.getElementById("root")!).render(<App api={window.todo} />);
