import timing from '../../../teleop-gateway/internal/gateway/timing.json'

const { control: defaults, limits } = timing
export const CAMERA_TIMING = timing.camera
export const TELEMETRY_TIMING = timing.telemetry
export const VEHICLE_ONLINE_MS = timing.vehicleOnlineMs
export const RECEIVER_TTL_MS = timing.receiverTtlMs

for (const group of [defaults, limits, timing.browser, CAMERA_TIMING, TELEMETRY_TIMING, { VEHICLE_ONLINE_MS, RECEIVER_TTL_MS }]) {
  if (Object.values(group).some(ms => !Number.isSafeInteger(ms) || ms <= 0 || ms > 0x7fffffff)) {
    throw new Error('Invalid duration in timing.json')
  }
}
if (CAMERA_TIMING.minStallMs > CAMERA_TIMING.maxStallMs ||
    timing.browser.sendBudgetMs >= defaults.watchdog_pause_ms ||
    timing.browser.leaseRenewMinMs > timing.browser.leaseRenewMaxMs) {
  throw new Error('Inconsistent timing.json limits')
}

export const CONTROL_TIMING = {
  ...timing.browser,
  tickMs: defaults.control_tick_ms,
  ackBudgetMs: defaults.ack_budget_ms,
  feedbackTimeoutMs: defaults.feedback_timeout_ms,
  rtcReconnectGraceMs: defaults.rtc_reconnect_grace_ms,
  mediaPauseGraceMs: defaults.media_pause_grace_ms,
} as const

export interface ServerTimingPolicy {
  control_tick_ms?: number;
  watchdog_pause_ms?: number;
  watchdog_lock_ms?: number;
  rtc_reconnect_grace_ms?: number;
  media_pause_grace_ms?: number;
  ack_budget_ms?: number;
  feedback_timeout_ms?: number;
}

export interface ResolvedControlTiming {
  tickMs: number;
  ackBudgetMs: number;
  feedbackTimeoutMs: number;
  rtcReconnectGraceMs: number;
  mediaPauseGraceMs: number;
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function resolveControlTiming(policy?: ServerTimingPolicy): ResolvedControlTiming {
  const tickMs = clampInt(policy?.control_tick_ms, limits.minTickMs, limits.maxTickMs, CONTROL_TIMING.tickMs);
  const pauseMs = clampInt(policy?.watchdog_pause_ms, limits.minPauseMs, limits.maxPauseMs,
    tickMs * defaults.watchdog_pause_ms / defaults.control_tick_ms);
  const lockMs = clampInt(policy?.watchdog_lock_ms, pauseMs + tickMs, limits.maxLockMs,
    pauseMs * defaults.watchdog_lock_ms / defaults.watchdog_pause_ms);
  const rtcReconnectGraceMs = clampInt(
    policy?.rtc_reconnect_grace_ms,
    pauseMs,
    Math.max(pauseMs, lockMs - tickMs),
    Math.min(CONTROL_TIMING.rtcReconnectGraceMs, Math.max(pauseMs, lockMs - tickMs)),
  );
  const ackBudgetMs = clampInt(policy?.ack_budget_ms, limits.minAckMs, limits.maxAckMs, CONTROL_TIMING.ackBudgetMs);
  const feedbackTimeoutMs = clampInt(
    policy?.feedback_timeout_ms,
    Math.max(ackBudgetMs, limits.minFeedbackMs),
    limits.maxFeedbackMs,
    CONTROL_TIMING.feedbackTimeoutMs,
  );
  const mediaPauseGraceMs = clampInt(policy?.media_pause_grace_ms, limits.minMediaGraceMs, limits.maxMediaGraceMs, CONTROL_TIMING.mediaPauseGraceMs);
  return { tickMs, ackBudgetMs, feedbackTimeoutMs, rtcReconnectGraceMs, mediaPauseGraceMs };
}
