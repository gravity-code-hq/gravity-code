import { useEffect, useState } from "react";
import { subscribeToRelativeTimeTick } from "@/utils/relative-time-ticker";
import { formatMessageTimestamp } from "@/utils/time";

function localDayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
}

/**
 * A stream timestamp that stays correct while it sits on screen.
 *
 * `formatMessageTimestamp` words an instant relative to today — "10:11 PM" only means anything
 * on the day it was sent. A label that is always visible outlives that day in a tab left open
 * overnight, so the calendar day is held as state and the label is re-worded when it rolls over.
 *
 * The "hour" tier wakes every half hour, so the label is at most that far behind midnight and
 * lands on it exactly in whole- and half-hour timezones. Setting the same key is a no-op, so a
 * mounted message re-renders once a day.
 */
export function useMessageTimestamp(time: number | null): string {
  const [, setDayKey] = useState(localDayKey);

  useEffect(() => subscribeToRelativeTimeTick("hour", () => setDayKey(localDayKey())), []);

  return time === null ? "" : formatMessageTimestamp(new Date(time));
}
