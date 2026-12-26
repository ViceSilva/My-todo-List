import { useEffect, useState } from "react";
import { TIME_ZONE, today, type LocalDate } from "@todo/core";

const wallClock = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const read = () => {
  const now = new Date();
  return `${today(now)} ${wallClock.format(now)}`;
};

/** Chile's date and time, kept current so a window left open overnight moves to the new day. */
export function useClock(): { today: LocalDate; time: string } {
  const [stamp, setStamp] = useState(read);
  useEffect(() => {
    const tick = () => setStamp(read());
    const timer = setInterval(tick, 15_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const [date, time] = stamp.split(" ") as [string, string];
  return { today: date, time };
}
