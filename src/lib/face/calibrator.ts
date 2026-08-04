/**
 * Per-subject calibration.
 *
 * A raw furrow value of 0.4 means nothing across faces — some people rest with
 * a permanently knitted brow. So we collect ~20s of that particular person and
 * express every later value as a z-score against their own distribution. No
 * label is emitted until the baseline is complete.
 *
 * This is the stage most tempting to skip and the one most guaranteed to break
 * the demo if skipped.
 */
import { INDEX_KEYS, type CalibrationSnapshot, type IndexValues } from "./types";

const BASELINE_MS = 20_000;

/**
 * Floors on the baseline standard deviation, per index.
 *
 * Someone who sits perfectly still through calibration produces a near-zero
 * variance, and then any twitch divides into a colossal z-score and the labels
 * strobe. These floors are the "sit still and nothing flickers" guarantee.
 */
const MIN_STD: Record<string, number> = {
  effort: 0.035,
  confusion: 0.04,
  valence: 0.035,
  fatigue: 0.03,
  attention: 0.045,
};
const DEFAULT_MIN_STD = 0.04;

interface Accumulator {
  n: number;
  mean: number;
  m2: number;
}

export interface Baseline {
  mean: Record<string, number>;
  std: Record<string, number>;
  samples: number;
}

export class Calibrator {
  private acc: Record<string, Accumulator> = {};
  /** face-present time accumulated so far; pauses when the face is lost */
  private elapsedMs = 0;
  private lastT: number | null = null;
  private ready = false;
  private baseline: Baseline | null = null;

  constructor() {
    this.reset();
  }

  reset() {
    this.acc = {};
    for (const k of INDEX_KEYS) this.acc[k] = { n: 0, mean: 0, m2: 0 };
    this.elapsedMs = 0;
    this.lastT = null;
    this.ready = false;
    this.baseline = null;
  }

  get isReady() {
    return this.ready;
  }

  getBaseline(): Baseline | null {
    return this.baseline;
  }

  /**
   * Called when the face is lost. The timer pauses rather than restarting —
   * someone who glances away 15 seconds in should not go back to zero.
   */
  pause() {
    this.lastT = null;
  }

  /** Feed one frame of indices. Returns the current calibration snapshot. */
  addFrame(t: number, values: IndexValues): CalibrationSnapshot {
    if (this.ready) return this.snapshot();

    if (this.lastT !== null) {
      // Clamp the delta so a backgrounded tab doesn't award 30s of "baseline"
      // in a single frame when it resumes.
      this.elapsedMs += Math.min(t - this.lastT, 250);
    }
    this.lastT = t;

    for (const k of INDEX_KEYS) {
      const x = values[k];
      if (!Number.isFinite(x)) continue;
      const a = this.acc[k];
      a.n += 1;
      const delta = x - a.mean;
      a.mean += delta / a.n;
      a.m2 += delta * (x - a.mean);
    }

    if (this.elapsedMs >= BASELINE_MS && this.acc.effort.n > 30) {
      this.finish();
    }
    return this.snapshot();
  }

  private finish() {
    const mean: Record<string, number> = {};
    const std: Record<string, number> = {};
    for (const k of INDEX_KEYS) {
      const a = this.acc[k];
      const variance = a.n > 1 ? a.m2 / (a.n - 1) : 0;
      mean[k] = a.mean;
      std[k] = Math.max(Math.sqrt(variance), MIN_STD[k] ?? DEFAULT_MIN_STD);
    }
    this.baseline = { mean, std, samples: this.acc.effort.n };
    this.ready = true;
  }

  /** z-score against this subject's own baseline. Empty until calibrated. */
  z(values: IndexValues): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.baseline) return out;
    for (const k of INDEX_KEYS) {
      out[k] = (values[k] - this.baseline.mean[k]) / this.baseline.std[k];
    }
    return out;
  }

  snapshot(): CalibrationSnapshot {
    if (this.ready) return { phase: "ready", progress: 1, remainingMs: 0 };
    const progress = Math.min(this.elapsedMs / BASELINE_MS, 1);
    return {
      phase: this.elapsedMs > 0 ? "collecting" : "idle",
      progress,
      remainingMs: Math.max(BASELINE_MS - this.elapsedMs, 0),
    };
  }
}

export const BASELINE_DURATION_MS = BASELINE_MS;
