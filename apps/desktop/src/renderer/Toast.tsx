import { useEffect, useState } from "react";
import type { Report } from "./history.ts";

/** The last change, with a way back, for a few seconds. */
export function Toast({ report, onUndo }: { report: Report | null; onUndo: () => void }) {
  const [gone, setGone] = useState(0);
  const [held, setHeld] = useState(false);
  const id = report?.id;
  useEffect(() => {
    if (id === undefined || held) return;
    const timer = setTimeout(() => setGone(id), 6000);
    return () => clearTimeout(timer);
  }, [id, held]);

  return (
    <div role="status" className="toast-region">
      {report && report.id !== gone && (
        <div className="toast" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
          <span>{report.text}</span>
          {report.canUndo && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                setHeld(false);
                onUndo();
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
