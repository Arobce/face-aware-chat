/**
 * MediaPipe initialisation and the per-frame pipeline.
 *
 * Everything in here runs in the browser. No frame, image, or landmark array
 * ever leaves the machine — only the derived labels do, and only when the user
 * sends a chat message.
 */
import {
  FaceLandmarker,
  FilesetResolver,
  type FaceLandmarkerResult,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";

import { BlinkMeter } from "./blinks";
import { Calibrator } from "./calibrator";
import {
  ZERO_POSE,
  headPoseFromMatrix,
  indices,
  rawFeatures,
  toBlendshapeMap,
  topBlendshapes,
} from "./features";
import { StateTracker } from "./tracker";
import type { FaceSnapshot, HeadPose, IndexValues, RawFeatures } from "./types";

export const WASM_PATH = "/wasm";
export const MODEL_PATH = "/models/face_landmarker.task";

/** Detection cadence. 60fps burns battery and buys nothing — the state layer
 *  smooths over ~1s regardless. */
export const DETECT_INTERVAL_MS = 1000 / 15;

/** How long a face must be missing before we say so rather than flicker. */
const FACE_LOST_MS = 1000;

export class ModelAssetError extends Error {
  constructor(
    message: string,
    readonly asset: string,
  ) {
    super(message);
    this.name = "ModelAssetError";
  }
}

/**
 * Fail loudly and specifically when the setup step was skipped. Left to
 * MediaPipe, a missing .task file surfaces as an opaque WASM abort.
 */
async function assertAsset(url: string, hint: string) {
  let res: Response;
  try {
    res = await fetch(url, { method: "HEAD", cache: "no-store" });
  } catch {
    throw new ModelAssetError(`Could not reach ${url}. ${hint}`, url);
  }
  if (!res.ok) {
    throw new ModelAssetError(
      `${url} returned ${res.status}. ${hint}`,
      url,
    );
  }
}

export async function createLandmarker(): Promise<FaceLandmarker> {
  await assertAsset(
    MODEL_PATH,
    "Run `npm run setup:assets` to download the face landmarker model.",
  );
  await assertAsset(
    `${WASM_PATH}/vision_wasm_internal.wasm`,
    "Run `npm run setup:assets` to copy the MediaPipe WASM bundle into public/wasm.",
  );

  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);

  const options = {
    baseOptions: { modelAssetPath: MODEL_PATH, delegate: "GPU" as const },
    outputFaceBlendshapes: true,
    outputFacialTransformationMatrixes: true,
    runningMode: "VIDEO" as const,
    // 2 rather than 1 so a second face can be *reported* instead of silently
    // swapped in; we still only ever track the largest one.
    numFaces: 2,
  };

  try {
    return await FaceLandmarker.createFromOptions(fileset, options);
  } catch {
    // Some integrated GPUs and locked-down browsers reject the GPU delegate.
    return await FaceLandmarker.createFromOptions(fileset, {
      ...options,
      baseOptions: { ...options.baseOptions, delegate: "CPU" },
    });
  }
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** MediaPipe returns 478 normalized landmarks, not a box. Compute one. */
export function boundingBox(
  landmarks: NormalizedLandmark[],
  width: number,
  height: number,
): Box {
  let minX = 1,
    minY = 1,
    maxX = 0,
    maxY = 0;
  for (const l of landmarks) {
    if (l.x < minX) minX = l.x;
    if (l.x > maxX) maxX = l.x;
    if (l.y < minY) minY = l.y;
    if (l.y > maxY) maxY = l.y;
  }
  const h = (maxY - minY) * height;
  // The mesh stops at the brow, so an unpadded box looks like it is slicing
  // the top of the head off. 8% vertical padding puts the forehead back.
  const padY = h * 0.08;
  return {
    x: minX * width,
    y: minY * height - padY,
    w: (maxX - minX) * width,
    h: h + padY,
  };
}

function largestFaceIndex(result: FaceLandmarkerResult): number {
  let best = 0;
  let bestArea = -1;
  result.faceLandmarks.forEach((lm, i) => {
    const b = boundingBox(lm, 1, 1);
    const area = b.w * b.h;
    if (area > bestArea) {
      bestArea = area;
      best = i;
    }
  });
  return best;
}

const ZERO_RAW: RawFeatures = {
  eyeClosed: 0,
  furrow: 0,
  innerRaise: 0,
  valence: 0,
  tension: 0,
  offAxis: 0,
};

const ZERO_INDICES: IndexValues = {
  effort: 0,
  confusion: 0,
  valence: 0,
  fatigue: 0,
  attention: 0,
};

export interface ProcessOutput {
  snapshot: FaceSnapshot;
  /** null when no face was found this tick */
  landmarks: NormalizedLandmark[] | null;
}

/**
 * Owns the stateful half of the pipeline: blink meter, calibrator, tracker.
 * One instance per mounted camera panel.
 */
export class FaceEngine {
  readonly blinkMeter = new BlinkMeter();
  readonly calibrator = new Calibrator();
  readonly tracker = new StateTracker();

  private lastSeenAt = 0;
  private lastSnapshot: FaceSnapshot | null = null;
  private frameTimes: number[] = [];

  recalibrate() {
    this.calibrator.reset();
    this.tracker.reset();
    this.blinkMeter.reset();
    this.lastSnapshot = null;
  }

  process(t: number, result: FaceLandmarkerResult | null): ProcessOutput {
    this.frameTimes.push(t);
    while (this.frameTimes.length && t - this.frameTimes[0] > 2000) {
      this.frameTimes.shift();
    }
    const span = this.frameTimes.length > 1 ? t - this.frameTimes[0] : 0;
    const fps = span > 0 ? ((this.frameTimes.length - 1) / span) * 1000 : 0;

    const faceCount = result?.faceLandmarks.length ?? 0;

    if (!result || faceCount === 0) {
      return { snapshot: this.holdLastState(t, fps), landmarks: null };
    }

    const idx = largestFaceIndex(result);
    const landmarks = result.faceLandmarks[idx];
    const categories = result.faceBlendshapes?.[idx]?.categories ?? [];
    const matrix = result.facialTransformationMatrixes?.[idx]?.data;

    const blendshapes = toBlendshapeMap(categories);
    const head: HeadPose = matrix ? headPoseFromMatrix(matrix) : ZERO_POSE;
    const raw = rawFeatures(blendshapes, head);
    const blinks = this.blinkMeter.update(t, raw.eyeClosed);
    const values = indices(raw, blinks);

    const calibration = this.calibrator.addFrame(t, values);
    const z = this.calibrator.z(values);
    const tracked = this.tracker.update(t, z);
    const calibrated = this.calibrator.isReady;

    this.lastSeenAt = t;

    const snapshot: FaceSnapshot = {
      t,
      status: "ready",
      faceDetected: true,
      faceLost: false,
      multipleFaces: faceCount > 1,
      blendshapes,
      topBlendshapes: topBlendshapes(blendshapes, 8),
      head,
      raw,
      indices: values,
      z,
      ema: calibrated ? tracked.ema : {},
      // Nothing is labelled until the subject's own baseline exists.
      states: calibrated ? tracked.states : {},
      confidence: calibrated ? tracked.confidence : {},
      dwell: calibrated ? tracked.dwell : {},
      blinks,
      calibration,
      fps,
    };

    this.lastSnapshot = snapshot;
    return { snapshot, landmarks };
  }

  /**
   * No face this tick. Freeze the last labels rather than decaying to neutral
   * silently — a state that quietly evaporates is worse than a stale one that
   * says so.
   */
  private holdLastState(t: number, fps: number): FaceSnapshot {
    this.calibrator.pause();
    const blinks = this.blinkMeter.tick(t);
    const lost = this.lastSeenAt === 0 || t - this.lastSeenAt > FACE_LOST_MS;

    const base: FaceSnapshot = this.lastSnapshot ?? {
      t,
      status: "no-face",
      faceDetected: false,
      faceLost: true,
      multipleFaces: false,
      blendshapes: {},
      topBlendshapes: [],
      head: ZERO_POSE,
      raw: ZERO_RAW,
      indices: ZERO_INDICES,
      z: {},
      ema: {},
      states: {},
      confidence: {},
      dwell: {},
      blinks,
      calibration: this.calibrator.snapshot(),
      fps,
    };

    return {
      ...base,
      t,
      status: lost ? "no-face" : base.status,
      faceDetected: false,
      faceLost: lost,
      multipleFaces: false,
      blinks,
      calibration: this.calibrator.snapshot(),
      fps,
    };
  }
}

/**
 * `detectForVideo` demands strictly increasing timestamps and throws on a
 * repeat, which happens whenever two rAF callbacks land inside the same
 * millisecond. Keep our own monotonic counter instead of trusting the clock.
 */
export class MonotonicClock {
  private last = 0;
  next(now: number): number {
    const t = now <= this.last ? this.last + 1 : now;
    this.last = t;
    return t;
  }
}
