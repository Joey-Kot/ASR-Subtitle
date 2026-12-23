// Shared by the renderer and the probe: without a final, text becomes
// displayable after this much quiet in the text stream.
export const settleMs = 1100

// Durations measured from the two speech onsets, never from socket setup.
// No sample text, audio or provider response is retained.
export interface Calibration {
  firstMs: number
  secondMs: number
  readyMs: number
  timed: boolean
}

export interface Tuning {
  calibration?: Calibration
  manualMs?: number
}

export function calibratedOffset(sample: Calibration | undefined, leadSeconds: number) {
  // Timestamped cues already refer to the source audio, not the response.
  return sample?.timed ? 0 : fallbackOffset(sample, leadSeconds)
}

export function fallbackOffset(sample: Calibration | undefined, leadSeconds: number) {
  if (!sample) return 0
  const lag = Math.round((sample.firstMs + sample.secondMs) / 2)
  // PlaybackCaptions uses the source media clock. The lead is a budget,
  // not another delay to subtract. Never schedule before receipt.
  return -Math.min(lag, leadSeconds * 1000) || 0
}

export function offsetLabel(ms: number) {
  return (ms > 0 ? '+' : '') + ms + ' ms'
}
