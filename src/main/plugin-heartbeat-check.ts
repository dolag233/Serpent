export interface HeartbeatCheckResult {
  readonly status: 'ok' | 'sleep-gap' | 'timeout';
  readonly nextHeartbeatAt: number;
  readonly nextCheckAt: number;
}

/**
 * Evaluates child liveness while tolerating OS suspend/sleep and clock jumps.
 * Only an elapsed heartbeat gap observed across normal Main timer ticks counts
 * as a child hang.
 */
export function evaluateHeartbeatCheck(input: {
  now: number;
  lastHeartbeatAt: number;
  lastCheckAt: number;
  checkIntervalMs: number;
  timeoutMs: number;
}): HeartbeatCheckResult {
  const tickDelta = input.now - input.lastCheckAt;
  const sleepGapThresholdMs = Math.max(input.checkIntervalMs * 2, input.timeoutMs);
  if (tickDelta < 0 || tickDelta > sleepGapThresholdMs) {
    return {
      status: 'sleep-gap',
      nextHeartbeatAt: input.now,
      nextCheckAt: input.now,
    };
  }
  if (input.now - input.lastHeartbeatAt > input.timeoutMs) {
    return {
      status: 'timeout',
      nextHeartbeatAt: input.lastHeartbeatAt,
      nextCheckAt: input.now,
    };
  }
  return {
    status: 'ok',
    nextHeartbeatAt: input.lastHeartbeatAt,
    nextCheckAt: input.now,
  };
}
