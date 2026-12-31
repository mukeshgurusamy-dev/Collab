/**
 * Lightweight NTP-style WebSocket Clock Offset Estimator.
 * Uses minimum-RTT filtering across periodic ping-pong samples to keep client
 * timestamps aligned with Cloudflare Durable Object server time within ~10–30ms.
 */

let bestRttMs = Number.POSITIVE_INFINITY;
let clockOffsetMs = 0;

export function recordClockSyncPong(t0: number, serverTime: number): void {
  const t3 = Date.now();
  const rtt = Math.max(0, t3 - t0);
  const sampleOffset = serverTime - (t0 + rtt / 2);

  // Prefer the lowest-RTT sample (least network queueing jitter), with gentle decay over time
  if (rtt <= bestRttMs + 15) {
    bestRttMs = Math.min(bestRttMs, rtt);
    clockOffsetMs = sampleOffset;
  } else {
    // Slowly adapt if network route changes
    clockOffsetMs = clockOffsetMs * 0.85 + sampleOffset * 0.15;
  }
}

export function resetClockSync(): void {
  bestRttMs = Number.POSITIVE_INFINITY;
  clockOffsetMs = 0;
}

export function getServerNow(): number {
  return Date.now() + clockOffsetMs;
}

export function getClockOffsetMs(): number {
  return Math.round(clockOffsetMs);
}
