import { createRoot } from "react-dom/client";
import type { Bridge } from "../shared/api.ts";
import { App } from "./App.tsx";
import { Capture } from "./Capture.tsx";
import "./styles.css";

declare global {
  interface Window {
    todo: Bridge;
  }
}

const root = createRoot(document.getElementById("root")!);
root.render(location.hash === "#capture" ? <Capture api={window.todo} /> : <App api={window.todo} />);
