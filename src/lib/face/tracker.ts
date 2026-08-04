/**
 * z-scores -> stable labels.
 *
 * Three mechanisms, each fixing a different failure:
 *   EMA        kills single-frame noise
 *   hysteresis stops the label oscillating when the value sits on a threshold
 *   dwell      stops a momentary excursion from reaching the prompt
 */
import {
  INDEX_KEYS,
  type ConfidenceMap,
  type DwellMap,
  type Level,
  type StateMap,
} from "./types";

const ALPHA = 0.15;

/** Asymmetric on purpose: easy to leave `medium`, hard to fall back to it. */
const ENTER_HIGH = 0.8;
const LEAVE_HIGH = 0.3;
const ENTER_LOW = -0.8;
const LEAVE_LOW = -0.3;

/** A level must hold this long before it is allowed to affect the prompt. */
const DWELL_MS = 1000;

interface Channel {
  ema: number;
  /** the published level */
  level: Level;
  /** -1 until the first commit; the initial `medium` is a default, not a call */
  committedAt: number;
  startedAt: number;
  /** what the thresholds currently say, before the dwell debounce */
  candidate: Level;
  candidateSince: number;
  seeded: boolean;
}

export interface TrackerResult {
  ema: Record<string, number>;
  states: StateMap;
  confidence: ConfidenceMap;
  dwell: DwellMap;
}

export class StateTracker {
  private channels: Record<string, Channel> = {};

  constructor() {
    this.reset();
  }

  reset() {
    this.channels = {};
    for (const k of INDEX_KEYS) {
      this.channels[k] = {
        ema: 0,
        level: "medium",
        committedAt: -1,
        startedAt: -1,
        candidate: "medium",
        candidateSince: 0,
        seeded: false,
      };
    }
  }

  update(t: number, z: Record<string, number>): TrackerResult {
    const ema: Record<string, number> = {};
    const states: StateMap = {};
    const confidence: ConfidenceMap = {};
    const dwell: DwellMap = {};

    for (const k of INDEX_KEYS) {
      const c = this.channels[k];
      if (c.startedAt < 0) {
        c.startedAt = t;
        c.candidateSince = t;
      }
      const x = z[k];
      if (Number.isFinite(x)) {
        c.ema = c.seeded ? c.ema + ALPHA * (x - c.ema) : x;
        c.seeded = true;
      }

      // Hysteresis is evaluated against the *published* level, so a candidate
      // that never commits cannot drag the exit threshold around with it.
      const proposed = nextLevel(c.level, c.ema);
      if (proposed !== c.candidate) {
        c.candidate = proposed;
        c.candidateSince = t;
      }

      // Dwell as a commit gate rather than a post-hoc flag. Thresholds alone
      // relabel roughly 40 times per two motionless minutes — the z-scores of
      // a still subject are standard normal by construction, so they cross 0.8
      // constantly. Requiring the candidate to survive a full second before it
      // is published takes that to zero without touching the constants.
      if (c.candidate !== c.level && t - c.candidateSince >= DWELL_MS) {
        c.level = c.candidate;
        c.committedAt = t;
      }

      const committed = c.committedAt >= 0;
      const held = t - (committed ? c.committedAt : c.startedAt);
      ema[k] = c.ema;
      states[k] = c.level;
      // Any committed level has already survived the dwell window by
      // construction. Only the startup default has to earn it on the clock.
      dwell[k] = committed || held >= DWELL_MS;
      confidence[k] = scoreConfidence(c.level, c.ema, held);
    }

    return { ema, states, confidence, dwell };
  }
}

function nextLevel(current: Level, ema: number): Level {
  if (current === "high") return ema < LEAVE_HIGH ? "medium" : "high";
  if (current === "low") return ema > LEAVE_LOW ? "medium" : "low";
  if (ema > ENTER_HIGH) return "high";
  if (ema < ENTER_LOW) return "low";
  return "medium";
}

/**
 * Confidence combines how far past the threshold the value sits with how long
 * it has held there, squashed to 0..1. It is surfaced everywhere a label is,
 * because a label without one is a claim we cannot support.
 */
function scoreConfidence(level: Level, ema: number, heldMs: number): number {
  const dwellFactor = clamp01(heldMs / DWELL_MS);
  if (level === "medium") {
    // Confidence in "medium" is confidence that nothing is happening.
    const magnitude = 1 - clamp01(Math.abs(ema) / ENTER_HIGH);
    return round2(clamp01(0.6 * magnitude + 0.4 * dwellFactor));
  }
  const past = Math.abs(ema) - LEAVE_HIGH;
  const magnitude = clamp01(past / 1.5);
  return round2(clamp01(0.65 * magnitude + 0.35 * dwellFactor));
}

function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}

function round2(x: number) {
  return Math.round(x * 100) / 100;
}

export const DWELL_DURATION_MS = DWELL_MS;
