/**
 * Shared types for the sensor -> state -> prompt pipeline.
 *
 * The state shape is deliberately generic (`Record<string, Level>` rather than
 * named face fields) so a second source — the EEG service — can be added later
 * without the chat route or the directive assembler knowing anything about it.
 */

export type Level = "low" | "medium" | "high";

/** index name -> level. Keys are never assumed downstream. */
export type StateMap = Record<string, Level>;
/** index name -> 0..1 confidence, parallel to StateMap. */
export type ConfidenceMap = Record<string, number>;
/** index name -> has the level held long enough to be trusted. */
export type DwellMap = Record<string, boolean>;

/**
 * One sensor channel's contribution. The chat route accepts a list of these;
 * adding EEG means appending a second entry, not editing the route.
 */
export interface StateSource {
  /** display name, e.g. "face" */
  name: string;
  states: StateMap;
  confidence: ConfidenceMap;
  dwell: DwellMap;
  /** operator-forced levels; these bypass confidence and dwell gating */
  overrides?: Partial<Record<string, Level | "auto">>;
}

export interface HeadPose {
  /** degrees, + is turning to the subject's left */
  yaw: number;
  /** degrees, + is chin up */
  pitch: number;
  /** degrees */
  roll: number;
}

/** Instantaneous measurements. These are described in the UI as *measured*. */
export interface RawFeatures {
  eyeClosed: number;
  furrow: number;
  innerRaise: number;
  valence: number;
  tension: number;
  /** degrees off the camera axis */
  offAxis: number;
}

/** The five indices that get calibrated, tracked and labelled. */
export interface IndexValues {
  effort: number;
  confusion: number;
  valence: number;
  fatigue: number;
  attention: number;
}

export const INDEX_KEYS = [
  "effort",
  "confusion",
  "valence",
  "fatigue",
  "attention",
] as const;

export type IndexKey = (typeof INDEX_KEYS)[number];

export interface Blendshape {
  name: string;
  score: number;
}

export interface BlinkSnapshot {
  /** blinks per minute over the trailing window */
  blinkRate: number;
  /** 0..1 fraction of the trailing window with eyes closed */
  perclos: number;
  eyesClosed: boolean;
  /** currently in a closure longer than the blink ceiling */
  longClosure: boolean;
  /** count of long closures in the trailing window (microsleep candidates) */
  longClosureCount: number;
  /** duration of the most recent completed closure, ms */
  lastClosureMs: number;
  /** how much of the window is filled, 0..1 — rate is unreliable below ~1 */
  windowFill: number;
}

export type CalibrationPhase = "idle" | "collecting" | "ready";

export interface CalibrationSnapshot {
  phase: CalibrationPhase;
  /** 0..1 */
  progress: number;
  remainingMs: number;
}

export type FaceStatus =
  | "idle"
  | "loading"
  | "ready"
  | "no-face"
  | "denied"
  | "error";

/** Everything one detection tick produces. Never leaves the browser intact. */
export interface FaceSnapshot {
  t: number;
  status: FaceStatus;
  faceDetected: boolean;
  /** true while a face has been absent long enough to report it */
  faceLost: boolean;
  multipleFaces: boolean;
  blendshapes: Record<string, number>;
  topBlendshapes: Blendshape[];
  head: HeadPose;
  raw: RawFeatures;
  indices: IndexValues;
  z: Record<string, number>;
  /** smoothed z, what the labels are actually derived from */
  ema: Record<string, number>;
  states: StateMap;
  confidence: ConfidenceMap;
  dwell: DwellMap;
  blinks: BlinkSnapshot;
  calibration: CalibrationSnapshot;
  fps: number;
}
