/**
 * Numeric checks on the state layer.
 *
 * The one that matters most is "sits still without flickering": if labels churn
 * while the subject is motionless, every phase downstream inherits the problem,
 * and it is not something you can eyeball reliably in a demo.
 *
 *   npm test
 */
import assert from "node:assert/strict";
import test from "node:test";

import { BlinkMeter } from "./blinks";
import { Calibrator } from "./calibrator";
import { headPoseFromMatrix, indices, rawFeatures } from "./features";
import { StateTracker } from "./tracker";
import { selectDirectives } from "./directives";
import { INDEX_KEYS, type IndexValues } from "./types";

const FRAME_MS = 1000 / 15;

/** Deterministic PRNG so a failure is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** Box-Muller on top of the seeded uniform. */
function gaussian(next: () => number) {
  return () => {
    const u = Math.max(next(), 1e-9);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
}

test("head pose: identity matrix is dead-on axis", () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const pose = headPoseFromMatrix(identity);
  assert.ok(Math.abs(pose.yaw) < 1e-9);
  assert.ok(Math.abs(pose.pitch) < 1e-9);
  assert.ok(Math.abs(pose.roll) < 1e-9);
});

test("head pose: a 30 degree yaw reads back as 30 degrees", () => {
  const a = (30 * Math.PI) / 180;
  // Column-major rotation about Y.
  const m = [
    Math.cos(a), 0, -Math.sin(a), 0,
    0, 1, 0, 0,
    Math.sin(a), 0, Math.cos(a), 0,
    0, 0, 0, 1,
  ];
  const pose = headPoseFromMatrix(m);
  assert.ok(Math.abs(pose.yaw - 30) < 0.01, `yaw was ${pose.yaw}`);
});

test("raw features: left/right pairs are averaged, not summed", () => {
  const raw = rawFeatures(
    { browDownLeft: 0.4, browDownRight: 0.2, eyeSquintLeft: 0, eyeSquintRight: 0 },
    { yaw: 0, pitch: 0, roll: 0 },
  );
  assert.ok(Math.abs(raw.furrow - 0.3) < 1e-9, `furrow was ${raw.furrow}`);
});

test("blink meter: counts normal blinks and reports a plausible rate", () => {
  const meter = new BlinkMeter();
  let t = 0;
  let snap = meter.update(t, 0);

  // 20s of history, one 200ms blink every 2s => 30/min.
  for (let i = 0; i < 15 * 20; i++) {
    const phase = t % 2000;
    const closed = phase < 200;
    snap = meter.update(t, closed ? 0.9 : 0.05);
    t += FRAME_MS;
  }

  assert.ok(
    Math.abs(snap.blinkRate - 30) < 4,
    `expected ~30 blinks/min, got ${snap.blinkRate.toFixed(1)}`,
  );
  // 200ms closed out of every 2000ms.
  assert.ok(
    Math.abs(snap.perclos - 0.1) < 0.03,
    `expected PERCLOS ~0.10, got ${snap.perclos.toFixed(3)}`,
  );
});

test("blink meter: a long closure is a microsleep candidate, not a blink", () => {
  const meter = new BlinkMeter();
  let t = 0;
  let snap = meter.update(t, 0.05);

  const closedFrom = 5000;
  const closedTo = 7000; // 2s — far past the 500ms blink ceiling
  for (let i = 0; i < 15 * 20; i++) {
    const closed = t >= closedFrom && t < closedTo;
    snap = meter.update(t, closed ? 0.95 : 0.05);
    t += FRAME_MS;
  }

  assert.equal(snap.blinkRate, 0, "a 2s closure must not increment the rate");
  assert.equal(snap.longClosureCount, 1);
  assert.ok(snap.perclos > 0.08, `PERCLOS should reflect the closure, got ${snap.perclos}`);
});

test("blink meter: hysteresis does not double-count a noisy closure", () => {
  const meter = new BlinkMeter();
  let t = 0;
  let snap = meter.update(t, 0.05);

  // One blink whose signal rattles between the two thresholds mid-closure.
  const values = [0.05, 0.6, 0.45, 0.5, 0.42, 0.7, 0.05, 0.05];
  for (const v of values) {
    snap = meter.update(t, v);
    t += FRAME_MS;
  }
  // Pad the window out so the rate can be computed at all.
  for (let i = 0; i < 15 * 10; i++) {
    snap = meter.update(t, 0.05);
    t += FRAME_MS;
  }
  // 1 blink in a 10s window -> 6/min. Two would read as 12/min.
  assert.ok(snap.blinkRate < 9, `double-counted: ${snap.blinkRate.toFixed(1)}/min`);
});

test("calibrator: completes after 20s of face-present time", () => {
  const cal = new Calibrator();
  const noise = gaussian(rng(7));
  let t = 0;
  let snap = cal.snapshot();
  assert.equal(snap.phase, "idle");

  while (!cal.isReady && t < 60_000) {
    snap = cal.addFrame(t, sample(noise));
    t += FRAME_MS;
  }
  assert.equal(snap.phase, "ready");
  assert.ok(t >= 19_000 && t <= 21_500, `finished at ${t}ms`);
});

test("calibrator: pausing preserves progress instead of restarting it", () => {
  const cal = new Calibrator();
  const noise = gaussian(rng(11));
  let t = 0;
  for (; t < 10_000; t += FRAME_MS) cal.addFrame(t, sample(noise));
  const before = cal.snapshot().progress;
  assert.ok(before > 0.4 && before < 0.6, `progress was ${before}`);

  // Face lost for 30s, then it comes back.
  cal.pause();
  t += 30_000;
  const after = cal.addFrame(t, sample(noise)).progress;
  assert.ok(after >= before, "progress went backwards after a pause");
  assert.ok(after < 0.6, `the gap leaked into the baseline: ${after}`);
});

test("calibrator: a still subject z-scores near zero, not off the scale", () => {
  const cal = new Calibrator();
  const noise = gaussian(rng(3));
  let t = 0;
  while (!cal.isReady) {
    cal.addFrame(t, sample(noise));
    t += FRAME_MS;
  }
  const base = cal.getBaseline();
  assert.ok(base);

  // A frame sitting exactly at the subject's mean must land at z = 0.
  const atMean = Object.fromEntries(
    INDEX_KEYS.map((k) => [k, base.mean[k]]),
  ) as unknown as IndexValues;
  for (const k of INDEX_KEYS) {
    assert.ok(Math.abs(cal.z(atMean)[k]) < 1e-9, `${k} drifted`);
  }
});

test("calibrator: a motionless baseline cannot produce explosive z-scores", () => {
  // Someone who freezes through calibration yields near-zero variance; without
  // a floor on the std, the smallest later twitch divides into a huge z.
  const cal = new Calibrator();
  let t = 0;
  const flat: IndexValues = {
    effort: 0.2,
    confusion: 0.1,
    valence: 0,
    fatigue: 0.05,
    attention: 0.9,
  };
  while (!cal.isReady) {
    cal.addFrame(t, { ...flat });
    t += FRAME_MS;
  }
  const twitch: IndexValues = { ...flat, effort: flat.effort + 0.01 };
  const z = cal.z(twitch);
  assert.ok(Math.abs(z.effort) < 1, `a 0.01 twitch produced z=${z.effort.toFixed(2)}`);
});

test("tracker: a motionless subject does not flicker", () => {
  // This is the spec's "verify by sitting still". After calibration a still
  // subject's z-scores are standard normal by construction, so raw thresholding
  // would relabel constantly; EMA + hysteresis + dwell are what stop it.
  const tracker = new StateTracker();
  const noise = gaussian(rng(42));
  let t = 0;
  const last: Record<string, string> = {};
  let changes = 0;

  for (let i = 0; i < 15 * 120; i++) {
    const z = Object.fromEntries(INDEX_KEYS.map((k) => [k, noise()]));
    const { states } = tracker.update(t, z);
    for (const k of INDEX_KEYS) {
      if (last[k] !== undefined && last[k] !== states[k]) changes++;
      last[k] = states[k];
    }
    t += FRAME_MS;
  }

  // 2 minutes, 5 channels. A handful of excursions is honest; churn is not.
  assert.ok(changes <= 10, `${changes} label changes in 2 minutes of stillness`);
});

test("tracker: a sustained shift is picked up, with hysteresis on the way back", () => {
  const tracker = new StateTracker();
  let t = 0;
  let states = tracker.update(t, { effort: 0 }).states;

  for (let i = 0; i < 15 * 5; i++) {
    states = tracker.update(t, { ...zeros(), effort: 2.5 }).states;
    t += FRAME_MS;
  }
  assert.equal(states.effort, "high", "a sustained +2.5z shift was not detected");

  // Falling back to just under the entry threshold must NOT drop the label —
  // that is the whole point of the asymmetric thresholds.
  for (let i = 0; i < 15 * 3; i++) {
    states = tracker.update(t, { ...zeros(), effort: 0.6 }).states;
    t += FRAME_MS;
  }
  assert.equal(states.effort, "high", "dropped out of high above the exit threshold");

  for (let i = 0; i < 15 * 5; i++) {
    states = tracker.update(t, { ...zeros(), effort: 0 }).states;
    t += FRAME_MS;
  }
  assert.equal(states.effort, "medium", "never returned to medium");
});

test("tracker: a momentary spike never reaches the published state", () => {
  const tracker = new StateTracker();
  let t = 0;
  let out = tracker.update(t, zeros());

  // Half a second of a large excursion — well past the threshold, well short
  // of the dwell window.
  for (let i = 0; i < 7; i++) {
    t += FRAME_MS;
    out = tracker.update(t, { ...zeros(), effort: 5 });
  }
  assert.equal(out.states.effort, "medium", "a 0.5s spike was published as a label");

  // Sustained, it does commit.
  for (let i = 0; i < 30; i++) {
    t += FRAME_MS;
    out = tracker.update(t, { ...zeros(), effort: 5 });
  }
  assert.equal(out.states.effort, "high");
  assert.equal(out.dwell.effort, true, "a committed level has already dwelled");
});

test("tracker: nothing is trusted in the first second of a session", () => {
  const tracker = new StateTracker();
  const early = tracker.update(1_000_000, zeros());
  assert.equal(early.dwell.effort, false, "the startup default must earn its dwell");
  const later = tracker.update(1_001_500, zeros());
  assert.equal(later.dwell.effort, true);
});

test("directives: gating drops medium, undwelled and low-confidence states", () => {
  const selected = selectDirectives([
    {
      name: "face",
      states: {
        effort: "high",
        confusion: "high",
        fatigue: "high",
        attention: "low",
        valence: "medium",
      },
      confidence: { effort: 0.9, confusion: 0.4, fatigue: 0.8, attention: 0.7, valence: 1 },
      dwell: { effort: true, confusion: true, fatigue: false, attention: true, valence: true },
    },
  ]);
  const keys = selected.map((d) => d.key).sort();
  assert.deepEqual(keys, ["attention", "effort"]);
  // Ordered by confidence so the strongest signal leads the block.
  assert.equal(selected[0].key, "effort");
});

test("directives: an override enters the prompt regardless of the estimate", () => {
  const selected = selectDirectives([
    {
      name: "face",
      states: { fatigue: "medium" },
      confidence: { fatigue: 0.1 },
      dwell: { fatigue: false },
      overrides: { fatigue: "high", effort: "auto" },
    },
  ]);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].key, "fatigue");
  assert.equal(selected[0].forced, true);
  assert.equal(selected[0].confidence, 1);
});

test("directives: text is behavioural, never a description of the user", () => {
  const selected = selectDirectives([
    {
      name: "face",
      states: { fatigue: "high", confusion: "high", valence: "low", attention: "low", effort: "high" },
      confidence: { fatigue: 1, confusion: 1, valence: 1, attention: 1, effort: 1 },
      dwell: { fatigue: true, confusion: true, valence: true, attention: true, effort: true },
    },
  ]);
  assert.equal(selected.length, 5);
  for (const d of selected) {
    const text = d.text.toLowerCase();
    for (const banned of ["camera", "webcam", "you look", "you seem", "expression", "emotion"]) {
      assert.ok(!text.includes(banned), `directive for ${d.key} mentions "${banned}"`);
    }
  }
});

test("end to end: blendshapes flow through to a labelled state", () => {
  const meter = new BlinkMeter();
  const cal = new Calibrator();
  const tracker = new StateTracker();
  const noise = gaussian(rng(19));
  let t = 0;

  const frame = (browDown: number) => {
    const bs = {
      browDownLeft: browDown,
      browDownRight: browDown,
      eyeSquintLeft: 0.1,
      eyeSquintRight: 0.1,
      eyeBlinkLeft: 0.05,
      eyeBlinkRight: 0.05,
      mouthPressLeft: 0.05,
      mouthPressRight: 0.05,
      browInnerUp: 0.1,
    };
    const raw = rawFeatures(bs, { yaw: 2, pitch: 1, roll: 0 });
    const blinks = meter.update(t, raw.eyeClosed);
    return indices(raw, blinks);
  };

  // Baseline: a relaxed brow with a little jitter.
  while (!cal.isReady) {
    cal.addFrame(t, frame(0.1 + noise() * 0.02));
    t += FRAME_MS;
  }

  // Then sustained furrowing.
  let states = tracker.update(t, cal.z(frame(0.1))).states;
  for (let i = 0; i < 15 * 5; i++) {
    states = tracker.update(t, cal.z(frame(0.45))).states;
    t += FRAME_MS;
  }
  assert.equal(states.effort, "high", "a clearly furrowed brow did not read as effort");
});

function zeros(): Record<string, number> {
  return Object.fromEntries(INDEX_KEYS.map((k) => [k, 0]));
}

function sample(noise: () => number): IndexValues {
  return {
    effort: 0.2 + noise() * 0.05,
    confusion: 0.1 + noise() * 0.04,
    valence: noise() * 0.06,
    fatigue: 0.05 + noise() * 0.02,
    attention: 0.9 + noise() * 0.05,
  };
}
