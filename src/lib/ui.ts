/**
 * Presentation metadata for the five indices.
 *
 * Colour is by *which* index dominates, never by valence — this is a
 * diagnostic instrument, not a mood ring, so "high fatigue" and "low valence"
 * are not both red-because-bad, they are their own channels.
 */
import type { FaceSnapshot, Level } from "./face/types";

export interface IndexMeta {
  key: string;
  label: string;
  color: string;
  /** what the raw signal is, stated as a measurement not an emotion */
  basis: string;
}

export const INDEX_META: IndexMeta[] = [
  { key: "effort", label: "effort", color: "#e6a33c", basis: "brow furrow + lip press" },
  { key: "confusion", label: "confusion", color: "#a98bff", basis: "inner brow raise" },
  { key: "valence", label: "valence", color: "#46c9a0", basis: "smile − frown − brow down" },
  { key: "fatigue", label: "fatigue", color: "#ff5f56", basis: "PERCLOS + blink rate" },
  { key: "attention", label: "attention", color: "#4d9dff", basis: "head off-axis + eye closure" },
];

export const NEUTRAL_COLOR = "#5b6470";

export function metaFor(key: string): IndexMeta {
  return (
    INDEX_META.find((m) => m.key === key) ?? {
      key,
      label: key,
      color: NEUTRAL_COLOR,
      basis: "",
    }
  );
}

export interface Dominant {
  key: string;
  level: Level;
  confidence: number;
}

/** The highest-confidence non-`medium` state, or null when nothing stands out. */
export function dominantState(
  states: Record<string, Level>,
  confidence: Record<string, number>,
): Dominant | null {
  let best: Dominant | null = null;
  for (const [key, level] of Object.entries(states)) {
    if (level === "medium") continue;
    const conf = confidence[key] ?? 0;
    if (!best || conf > best.confidence) best = { key, level, confidence: conf };
  }
  return best;
}

/** The single line drawn above the tracking box. */
export function overlayLabel(s: FaceSnapshot | null): {
  text: string;
  color: string;
} {
  if (!s || s.status === "loading" || s.status === "idle") {
    return { text: "starting", color: NEUTRAL_COLOR };
  }
  if (s.calibration.phase !== "ready") {
    const secs = Math.ceil(s.calibration.remainingMs / 1000);
    return { text: `calibrating ${secs}s`, color: NEUTRAL_COLOR };
  }
  if (s.faceLost) return { text: "no face", color: NEUTRAL_COLOR };

  const dom = dominantState(s.states, s.confidence);
  if (!dom) return { text: "neutral", color: NEUTRAL_COLOR };
  return {
    text: `${dom.key} · ${dom.level} · ${dom.confidence.toFixed(2)}`,
    color: metaFor(dom.key).color,
  };
}

export function fmt(x: number, digits = 2): string {
  if (!Number.isFinite(x)) return "—";
  return x.toFixed(digits);
}

export function signed(x: number, digits = 2): string {
  if (!Number.isFinite(x)) return "—";
  return `${x >= 0 ? "+" : ""}${x.toFixed(digits)}`;
}

/** Blendshape names are camelCase; the panel reads better spaced out. */
export function humanizeBlendshape(name: string): string {
  return name.replace(/([A-Z])/g, " $1").toLowerCase().trim();
}
