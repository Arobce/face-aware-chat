/**
 * Blink meter: two-threshold closure detection, blink rate and PERCLOS.
 *
 * This is the most defensible signal in the project because it needs no
 * expression from the subject at all — it works on someone with a completely
 * still face. Rate and PERCLOS are reported together on purpose: a low rate
 * with short closures is focus, a high rate with long closures is fading, and
 * neither number alone can tell those apart.
 */
import type { BlinkSnapshot } from "./types";

/** Enter/leave thresholds. A single threshold double-counts on noisy frames. */
const ENTER_CLOSED = 0.55;
const LEAVE_CLOSED = 0.35;

/** A closure shorter than this is a detection artefact, not a blink. */
const MIN_BLINK_MS = 50;
/** Longer than this is a microsleep candidate and must not count as a blink. */
const MAX_BLINK_MS = 500;

const WINDOW_MS = 20_000;
/** Below this much history the rate is too noisy to report honestly. */
const MIN_WINDOW_MS = 4_000;

interface Sample {
  t: number;
  closed: boolean;
}

export class BlinkMeter {
  private samples: Sample[] = [];
  private blinkTimes: number[] = [];
  private longClosureTimes: number[] = [];
  private closed = false;
  private closureStart = 0;
  private lastClosureMs = 0;
  private longClosure = false;

  reset() {
    this.samples = [];
    this.blinkTimes = [];
    this.longClosureTimes = [];
    this.closed = false;
    this.closureStart = 0;
    this.lastClosureMs = 0;
    this.longClosure = false;
  }

  /**
   * Feed one frame. `t` is a monotonic ms clock, `eyeClosed` the averaged
   * eyeBlink blendshape.
   */
  update(t: number, eyeClosed: number): BlinkSnapshot {
    if (!this.closed && eyeClosed > ENTER_CLOSED) {
      this.closed = true;
      this.closureStart = t;
    } else if (this.closed && eyeClosed < LEAVE_CLOSED) {
      const duration = t - this.closureStart;
      this.closed = false;
      this.longClosure = false;
      this.lastClosureMs = duration;
      if (duration >= MIN_BLINK_MS && duration <= MAX_BLINK_MS) {
        this.blinkTimes.push(t);
      } else if (duration > MAX_BLINK_MS) {
        this.longClosureTimes.push(t);
      }
    }

    // Flag an in-progress long closure as soon as it crosses the ceiling, so
    // the UI can show a microsleep candidate while the eyes are still shut.
    this.longClosure = this.closed && t - this.closureStart > MAX_BLINK_MS;

    this.samples.push({ t, closed: this.closed });
    this.trim(t);

    return this.snapshot(t);
  }

  /**
   * Advance the window without a measurement — used while the face is lost, so
   * stale samples age out instead of freezing the numbers.
   */
  tick(t: number): BlinkSnapshot {
    this.trim(t);
    return this.snapshot(t);
  }

  private trim(t: number) {
    const cutoff = t - WINDOW_MS;
    while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift();
    while (this.blinkTimes.length && this.blinkTimes[0] < cutoff) this.blinkTimes.shift();
    while (this.longClosureTimes.length && this.longClosureTimes[0] < cutoff) {
      this.longClosureTimes.shift();
    }
  }

  private snapshot(t: number): BlinkSnapshot {
    const span = this.samples.length ? t - this.samples[0].t : 0;
    const windowFill = Math.min(span / WINDOW_MS, 1);

    let closedFrames = 0;
    for (const s of this.samples) if (s.closed) closedFrames++;
    const perclos = this.samples.length ? closedFrames / this.samples.length : 0;

    // Extrapolating a rate from two seconds of history reads as a wild number
    // swinging on the panel; report 0 until there is enough window to divide by.
    const effectiveSpan = Math.max(span, MIN_WINDOW_MS);
    const blinkRate =
      span < MIN_WINDOW_MS ? 0 : (this.blinkTimes.length / effectiveSpan) * 60_000;

    return {
      blinkRate,
      perclos,
      eyesClosed: this.closed,
      longClosure: this.longClosure,
      longClosureCount: this.longClosureTimes.length,
      lastClosureMs: this.lastClosureMs,
      windowFill,
    };
  }
}
