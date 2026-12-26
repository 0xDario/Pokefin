"use client";

import { useEffect, useState } from "react";
import { fetchVolumeMetrics } from "../../../lib/clientMarketData";
import { logCaughtError } from "../../../lib/logger";
import { VolumeMetricsSummary } from "../types";

type VolumeMetrics = Record<number, VolumeMetricsSummary>;

const EMPTY_METRICS: VolumeMetrics = {};

/** The sales figures could not be read. Shown by SalesFiguresNotice. */
export interface VolumeFailure {
  retrying: boolean;
  retry: () => void;
}

/**
 * Sales-volume metrics keyed by product_id.
 *
 * Pass `initialMetrics` when the caller already has the data server-rendered
 * (see getCachedVolumeMetrics): the hook then skips the client fetch entirely
 * and the values are present on the very first paint. Called with no argument
 * it falls back to the session-cached client fetch.
 *
 * `volumeMetrics` is referentially stable: the server-supplied object is
 * returned as-is, every client consumer gets the same cached object from
 * fetchVolumeMetrics, and the initial value is a shared empty constant.
 * `volumeFailure` is null unless the figures are missing because of a failure.
 */
export function useVolumeMetrics(initialMetrics?: VolumeMetrics | null): {
  volumeMetrics: VolumeMetrics;
  volumeFailure: VolumeFailure | null;
} {
  // Gate on content, not existence: getCachedVolumeMetrics returns {} when the
  // RPC fails, and the page rendered with it keeps that {} until it
  // regenerates. Treating {} as "data supplied" would suppress the client
  // fetch and leave every volume surface blank with no retry path.
  const hasInitial =
    initialMetrics != null && Object.keys(initialMetrics).length > 0;
  const [clientMetrics, setClientMetrics] = useState<VolumeMetrics | null>(null);
  const [attempt, setAttempt] = useState(1);
  const [failedAttempt, setFailedAttempt] = useState(0);

  useEffect(() => {
    if (hasInitial) return;

    let cancelled = false;

    fetchVolumeMetrics()
      .then((result) => {
        if (!cancelled) setClientMetrics(result);
      })
      .catch((error: unknown) => {
        logCaughtError("volume_metrics_load_failed", error);
        if (!cancelled) setFailedAttempt(attempt);
      });

    return () => {
      cancelled = true;
    };
  }, [hasInitial, attempt]);

  // Read the server value straight from the prop rather than seeding state
  // with it. A router.refresh() or a navigation after the server cache
  // refreshed hands down a NEW object, and state initialised on first render
  // would pin the stale one forever.
  const volumeMetrics = hasInitial ? initialMetrics : (clientMetrics ?? EMPTY_METRICS);
  const failed = !hasInitial && clientMetrics === null && failedAttempt > 0;
  return {
    volumeMetrics,
    volumeFailure: failed
      ? { retrying: failedAttempt < attempt, retry: () => setAttempt(attempt + 1) }
      : null,
  };
}
