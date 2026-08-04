/**
 * Blendshapes + head pose -> raw features -> the five indices.
 *
 * Nothing here is thresholded or labelled: these are unitless instantaneous
 * values whose only job is to have variance that the calibrator can z-score.
 */
import type { Blendshape, HeadPose, IndexValues, RawFeatures } from "./types";

const RAD2DEG = 180 / Math.PI;

/** Average of the left/right pair of a blendshape, e.g. `browDown`. */
function pair(bs: Record<string, number>, base: string): number {
  const l = bs[`${base}Left`] ?? 0;
  const r = bs[`${base}Right`] ?? 0;
  return (l + r) / 2;
}

function one(bs: Record<string, number>, name: string): number {
  return bs[name] ?? 0;
}

export function toBlendshapeMap(
  categories: { categoryName?: string; displayName?: string; score: number }[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of categories) {
    const name = c.categoryName || c.displayName;
    if (name) out[name] = c.score;
  }
  return out;
}

export function topBlendshapes(
  bs: Record<string, number>,
  n = 8,
): Blendshape[] {
  return Object.entries(bs)
    .filter(([name]) => name !== "_neutral")
    .map(([name, score]) => ({ name, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

/**
 * Head pose from MediaPipe's 4x4 facial transformation matrix.
 * The matrix arrives column-major, so element (row i, col j) is m[j*4 + i].
 */
export function headPoseFromMatrix(m: number[] | Float32Array): HeadPose {
  const r = (i: number, j: number) => m[j * 4 + i];
  const yaw = Math.atan2(-r(2, 0), Math.hypot(r(2, 1), r(2, 2)));
  const pitch = Math.atan2(r(2, 1), r(2, 2));
  const roll = Math.atan2(r(1, 0), r(0, 0));
  return { yaw: yaw * RAD2DEG, pitch: pitch * RAD2DEG, roll: roll * RAD2DEG };
}

export const ZERO_POSE: HeadPose = { yaw: 0, pitch: 0, roll: 0 };

/**
 * MediaPipe's pitch comes back near ±180° for a head facing the camera because
 * the matrix's Z axis points away from the viewer. Fold it back to a signed
 * offset from straight-on so `offAxis` means what it says.
 */
function foldPitch(pitch: number): number {
  if (pitch > 90) return pitch - 180;
  if (pitch < -90) return pitch + 180;
  return pitch;
}

export function rawFeatures(
  bs: Record<string, number>,
  head: HeadPose,
): RawFeatures {
  const browDown = pair(bs, "browDown");
  const eyeSquint = pair(bs, "eyeSquint");
  const mouthSmile = pair(bs, "mouthSmile");
  const mouthFrown = pair(bs, "mouthFrown");
  const mouthPress = pair(bs, "mouthPress");

  return {
    eyeClosed: pair(bs, "eyeBlink"),
    furrow: browDown + 0.5 * eyeSquint,
    innerRaise: one(bs, "browInnerUp"),
    valence: mouthSmile - mouthFrown - 0.4 * browDown,
    tension: mouthPress + 0.3 * one(bs, "mouthPucker"),
    offAxis: Math.hypot(head.yaw, foldPitch(head.pitch)),
  };
}

/**
 * Combine raw features and the blink meter into the five indices.
 *
 * Absolute scale is irrelevant — every one of these is z-scored against the
 * subject's own baseline before anything is labelled. What matters is that each
 * is monotone in the direction its name implies.
 */
export function indices(
  raw: RawFeatures,
  blinks: { perclos: number; blinkRate: number; longClosureCount: number },
): IndexValues {
  const drowsy = blinks.perclos + blinks.blinkRate / 60 + blinks.longClosureCount * 0.05;

  return {
    // ~AU4 plus jaw/lip strain: the classic "working at it" pattern.
    effort: raw.furrow + 0.5 * raw.tension,
    // ~AU1 (inner brow raise) is the puzzlement marker; furrow co-occurs.
    confusion: raw.innerRaise + 0.4 * raw.furrow,
    valence: raw.valence,
    // PERCLOS-led, which is the part with published validation behind it.
    fatigue: 1.5 * blinks.perclos + 0.5 * (blinks.blinkRate / 30) + drowsy * 0.2,
    // High = looking at the screen with open eyes.
    attention: 1 - Math.min(raw.offAxis / 25, 2) - blinks.perclos,
  };
}
