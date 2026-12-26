"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { logCaughtError } from "../../lib/logger";
import RetryNotice from "../RetryNotice";

type Charts = typeof import("./ChartBundle");

// One script for every chart of the site. Kept here once it is loaded, so that
// all charts on a page appear together, also when only one of them asked again.
let charts: Charts | null = null;
let request: Promise<void> | null = null;
const waiting = new Set<() => void>();

function subscribe(onLoad: () => void) {
  waiting.add(onLoad);
  return () => void waiting.delete(onLoad);
}

// Not next/dynamic: it keeps a failed import for as long as the tab is open. A
// new import() asks for the script again.
function loadCharts(): Promise<void> {
  request ??= import("./ChartBundle")
    .then((loaded) => {
      charts = loaded;
      waiting.forEach((onLoad) => onLoad());
    })
    .catch((error: unknown) => {
      logCaughtError("chart_script_failed", error);
      throw error;
    })
    .finally(() => {
      request = null;
    });
  return request;
}

interface LazyChartProps {
  /** The height of the chart, for what is in its place until it is there. */
  heightClassName: string;
  /** Shown while the script loads, when a grey box will not do. */
  placeholder?: ReactNode;
  /** What the page shows around the chart that the chart itself brings along. */
  frame?: (message: ReactNode) => ReactNode;
  children: (charts: Charts) => ReactNode;
}

/**
 * Every chart goes through here (see ChartBundle.tsx). Recharts is about 109 KB
 * gzip and is fetched when the first chart mounts. When that fails, only the
 * chart is missing, and the page around it stays.
 */
export default function LazyChart({ heightClassName, placeholder, frame, children }: LazyChartProps) {
  const loaded = useSyncExternalStore(subscribe, () => charts, () => null);
  const [attempt, setAttempt] = useState(1);
  const [failures, setFailures] = useState(0);

  useEffect(() => {
    if (!charts) loadCharts().catch(() => setFailures(attempt));
  }, [attempt]);

  if (loaded) return children(loaded);
  if (failures === 0) {
    return (
      placeholder ?? (
        <div className={`${heightClassName} w-full animate-pulse rounded-md border border-slate-200 bg-slate-100`} />
      )
    );
  }

  // Twice in a row: after a release the old script is gone for good, and only
  // the new version of the page knows the new one.
  const reload = failures > 1;
  const message = (
    <div
      className={`${heightClassName} flex w-full items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50 px-4 text-center`}
    >
      <RetryNotice
        text={reload ? "The chart still could not be loaded." : "The chart could not be loaded."}
        action={reload ? "Reload the page" : undefined}
        busy={failures < attempt}
        onRetry={() => (reload ? window.location.reload() : setAttempt(attempt + 1))}
      />
    </div>
  );
  return frame ? frame(message) : message;
}
