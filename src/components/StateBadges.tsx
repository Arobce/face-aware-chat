"use client";

/**
 * The five inferred states, with confidence on every one.
 *
 * These are inferences, and the copy says so. What was *measured* — brow
 * furrow, eye closure, head off-axis — lives in the debug panel; what is
 * *inferred* lives here and never appears without a confidence number.
 */
import type { FaceSnapshot, Level } from "@/lib/face/types";
import { INDEX_META, NEUTRAL_COLOR } from "@/lib/ui";

interface Props {
  snapshot: FaceSnapshot | null;
  overrides: Record<string, Level | "auto">;
}

const LEVEL_POSITION: Record<Level, string> = {
  low: "12.5%",
  medium: "50%",
  high: "87.5%",
};

export default function StateBadges({ snapshot, overrides }: Props) {
  const calibrating = !snapshot || snapshot.calibration.phase !== "ready";

  return (
    <section aria-label="Inferred states" className="border-rule border">
      <header className="border-rule text-dim flex items-baseline justify-between border-b px-3 py-2">
        <h2 className="num text-[11px] tracking-[0.14em] uppercase">inferred</h2>
        <span className="num text-faint text-[10px]">
          {calibrating ? "awaiting baseline" : "z-scored per subject"}
        </span>
      </header>

      <ul className="divide-rule divide-y">
        {INDEX_META.map((meta) => {
          const override = overrides[meta.key];
          const forced = override && override !== "auto";
          const level = forced
            ? (override as Level)
            : (snapshot?.states[meta.key] ?? null);
          const confidence = forced ? 1 : (snapshot?.confidence[meta.key] ?? 0);
          const dwelled = forced || (snapshot?.dwell[meta.key] ?? false);
          const active = level && level !== "medium";
          const color = active ? meta.color : NEUTRAL_COLOR;

          return (
            <li key={meta.key} className="px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="num text-[12px]" style={{ color }}>
                  {meta.label}
                </span>
                <span className="num text-[11px]">
                  {calibrating && !forced ? (
                    <span className="text-faint">calibrating</span>
                  ) : (
                    <>
                      <span style={{ color }}>{level ?? "—"}</span>
                      <span className="text-faint"> · </span>
                      <span className="text-dim">{confidence.toFixed(2)}</span>
                      {forced && <span className="text-alarm"> ·f</span>}
                      {!dwelled && !forced && (
                        <span className="text-faint" title="has not held long enough to reach the prompt">
                          {" "}
                          ·w
                        </span>
                      )}
                    </>
                  )}
                </span>
              </div>

              {/* Three-position scale: low | medium | high, with a marker at
                  the current level and a confidence bar beneath it. */}
              <div className="relative mt-1.5 h-[3px] w-full bg-[#12151a]">
                <div
                  className="meter-fill absolute inset-y-0 left-0"
                  style={{
                    width: `${(calibrating && !forced ? 0 : confidence) * 100}%`,
                    background: color,
                    opacity: active ? 0.9 : 0.35,
                  }}
                />
                {!calibrating || forced ? (
                  <span
                    className="absolute -top-[2px] h-[7px] w-[2px]"
                    style={{
                      left: LEVEL_POSITION[level ?? "medium"],
                      background: color,
                    }}
                  />
                ) : null}
              </div>
              <div className="text-faint mt-1 text-[10px]">{meta.basis}</div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
