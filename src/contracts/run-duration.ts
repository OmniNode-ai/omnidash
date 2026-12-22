// OMN-24615 AC8: the one run duration every page shows, as the backend's metering summary serves it
// (summary_json.run_duration): execution_ms, the time the handler spent on the run from pickup to its terminal event.
// latency_ms is the model call, shown only on the run detail as Model call time.
export const RUN_DURATION = {
  column: 'execution_ms',
  label: 'Duration',
  definition: 'Milliseconds the handler spent on the run, from pickup to its terminal event. Absent means not measured.',
} as const;

export const MODEL_CALL_TIME_LABEL = 'Model call time';

/**
 * OMN-27474 AC4: the run's model call time. latency_ms when the row serves it (a local run, and a served 0 is a
 * figure); otherwise delegation_latency_ms, the only column a cloud run's canonical terminal fills. Never the Duration.
 */
export function modelCallTimeOf(
  run: { readonly latency_ms?: unknown; readonly delegation_latency_ms?: unknown } | null | undefined,
): unknown {
  const latency = run?.latency_ms;
  return latency === null || latency === undefined ? run?.delegation_latency_ms : latency;
}

/**
 * OMN-27474 AC40: when dev first ran the cloud run timing (omnimarket #8237, pinned by omninode_infra 7ad5bd6f). A cloud
 * run recorded before it never carried its whole-run time; one recorded since carries it unless the cloud lost it.
 */
export const CLOUD_RUN_TIMING_SINCE = '2026-12-21T03:46:15Z';

/** OMN-27474 AC40: why a cloud run recorded before CLOUD_RUN_TIMING_SINCE has no Duration. */
export const HOSTED_DURATION_REASON = 'recorded before the cloud kept the whole-run time.';

/** OMN-27474 AC40: why a later cloud run (or one with no readable time) has no Duration. No cause is claimed. */
export const HOSTED_DURATION_UNRECORDED = 'the cloud did not record this run\'s whole-run time.';

function recordedBeforeCloudTiming(recordedAt: unknown): boolean {
  if (typeof recordedAt !== 'string' && !(recordedAt instanceof Date)) return false;
  const at = recordedAt instanceof Date ? recordedAt.getTime() : Date.parse(recordedAt);
  return Number.isFinite(at) && at < Date.parse(CLOUD_RUN_TIMING_SINCE);
}

/**
 * The Duration text: as formatted, except a hosted run with no served duration says why it is not measured. A run
 * recorded before the cloud kept the whole-run time says so; any other says only that the cloud did not record it.
 */
export function durationText(formatted: string, value: unknown, hosted: boolean, recordedAt?: unknown): string {
  if (!hosted || !(value === null || value === undefined)) return formatted;
  return `Not measured: ${recordedBeforeCloudTiming(recordedAt) ? HOSTED_DURATION_REASON : HOSTED_DURATION_UNRECORDED}`;
}

/** The run's served duration, read from the one column the backend names. */
export function runDurationOf(run: Readonly<Record<string, unknown>> | null | undefined): unknown {
  return run?.[RUN_DURATION.column];
}
