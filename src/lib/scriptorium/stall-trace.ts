/** Diagnostic timing for one worker job. A slow flag never cancels the job. CPU time is not available here. */
export type WorkerObservation = {
  role: "jpeg" | "source";
  generation: number;
  queueDelayMs: number;
  attempt: number | null;
  bytes: number;
  progressGapsMs: number[];
  longestSilenceMs: number;
  hiddenOverlapMs: number;
  cancelled: boolean;
  slow: boolean;
  cpuMs: null;
  wallMs: number;
};

const SLOW_MS = 15_000;
const GAP_MS = 2_000;

export function startObservation(role: WorkerObservation["role"], generation: number) {
  const queuedAt = performance.now();
  let heard = queuedAt;
  let startedAt: number | null = null;
  let hiddenMs = 0;
  let hiddenSince: number | null = null;
  const gaps: number[] = [];
  const hidden = () => {
    const doc = (globalThis as { document?: { hidden?: boolean } }).document;
    return !!doc?.hidden;
  };
  if (hidden()) hiddenSince = queuedAt;
  const timer = setInterval(() => {
    const now = performance.now();
    if (hidden()) {
      if (hiddenSince === null) hiddenSince = now;
    } else if (hiddenSince !== null) {
      hiddenMs += now - hiddenSince;
      hiddenSince = null;
    }
  }, 250);
  return {
    markStarted() {
      const now = performance.now();
      if (startedAt === null) startedAt = now;
      heard = now;
    },
    markProgress() {
      const now = performance.now();
      const gap = now - heard;
      if (gap >= GAP_MS) gaps.push(Math.round(gap));
      heard = now;
    },
    finish(input: { bytes: number; attempt: number | null; cancelled: boolean }): WorkerObservation {
      clearInterval(timer);
      const now = performance.now();
      if (hiddenSince !== null) hiddenMs += now - hiddenSince;
      const open = now - heard;
      if (open >= GAP_MS) gaps.push(Math.round(open));
      const wallMs = now - queuedAt;
      const longestSilenceMs = gaps.reduce((max, gap) => Math.max(max, gap), 0);
      return {
        role,
        generation,
        queueDelayMs: Math.max(0, Math.round((startedAt ?? now) - queuedAt)),
        attempt: input.attempt,
        bytes: input.bytes,
        progressGapsMs: gaps,
        longestSilenceMs,
        hiddenOverlapMs: Math.round(hiddenMs),
        cancelled: input.cancelled,
        slow: !input.cancelled && (wallMs >= SLOW_MS || longestSilenceMs >= SLOW_MS),
        cpuMs: null,
        wallMs: Math.round(wallMs),
      };
    },
  };
}
