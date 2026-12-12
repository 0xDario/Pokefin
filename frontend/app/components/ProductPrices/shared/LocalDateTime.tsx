"use client";

import { useSyncExternalStore } from "react";

// Nothing to subscribe to: the store only tells the hydration pass apart from
// every render after it.
const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

const FULL_WITH_ZONE: Intl.DateTimeFormatOptions = { timeZoneName: "short" };

interface LocalDateTimeProps {
  /** An instant, as an ISO string that carries its offset ("...Z"). */
  iso: string;
  /**
   * Which parts to show; by default the full date and time with the zone's
   * name. The server pass names its zone (UTC) whatever is asked for here,
   * because that time is not the viewer's.
   */
  format?: Intl.DateTimeFormatOptions;
}

/**
 * A timestamp shown in the viewer's own zone and locale.
 *
 * The server knows neither, so it renders UTC in a pinned locale and the
 * browser repeats exactly that while hydrating; only afterwards does the text
 * switch to local time. Formatting in the viewer's zone straight away gives
 * the server and the browser different strings, which fails hydration (React
 * error #418) and throws the server-rendered tree away.
 */
export default function LocalDateTime({
  iso,
  format = FULL_WITH_ZONE,
}: LocalDateTimeProps) {
  const hydrated = useSyncExternalStore(
    subscribe,
    getClientSnapshot,
    getServerSnapshot
  );

  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";

  return hydrated
    ? date.toLocaleString(undefined, format)
    : date.toLocaleString("en-US", {
        ...format,
        timeZone: "UTC",
        timeZoneName: "short",
      });
}
