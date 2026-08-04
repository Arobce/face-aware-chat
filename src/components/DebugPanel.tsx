"use client";

/**
 * The live numeric readout. This is a first-class feature, not a dev
 * afterthought — it is what makes the claim "we are reading a face" checkable
 * rather than something you have to take on faith.
 *
 * Freeze pauses the *panel* only. Detection, calibration and the blink meter
 * keep running underneath, so a frozen reading is still a real one.
 */
import { useEffect, useState } from "react";

import type { FaceSnapshot, Level } from "@/lib/face/types";
import { INDEX_META, fmt, humanizeBlendshape, signed } from "@/lib/ui";

interface Props {
  snapshot: FaceSnapshot | null;
  overrides: Record<string, Level | "auto">;
  onOverride: (key: string, value: Level | "auto") => void;
  onRecalibrate: () => void;
}

const OVERRIDE_OPTIONS: (Level | "auto")[] = ["auto", "low", "medium", "high"];

export default function DebugPanel({
  snapshot,
  overrides,
  onOverride,
  onRecalibrate,
}: Props) {
  const [frozen, setFrozen] = useState(false);
  const [held, setHeld] = useState<FaceSnapshot | null>(null);
  const [copied, setCopied] = useState(false);

  // Freezing captures the current reading; detection carries on underneath.
  const s = frozen ? held : snapshot;
  const toggleFreeze = () => {
    if (!frozen) setHeld(snapshot);
    setFrozen(!frozen);
  };

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(id);
  }, [copied]);

  const copyFrame = async () => {
    if (!s) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(s.blendshapes, null, 2));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      aria-label="Debug readout"
      className="border-rule flex h-full min-h-0 flex-col border"
    >
      <header className="border-rule flex items-center justify-between gap-2 border-b px-3 py-2">
        <h2 className="num text-dim text-[11px] tracking-[0.14em] uppercase">
          debug
        </h2>
        <div className="flex items-center gap-1.5">
          <span className="num text-faint text-[10px]">
            {s ? `${s.fps.toFixed(0)}fps` : "—"}
          </span>
          <button
            onClick={onRecalibrate}
            className="num border-rule-bright text-dim hover:text-fg hover:border-attention border px-2 py-0.5 text-[10px] uppercase"
          >
            recal
          </button>
          <button
            onClick={toggleFreeze}
            aria-pressed={frozen}
            className="num border px-2 py-0.5 text-[10px] uppercase"
            style={{
              borderColor: frozen ? "#e6a33c" : "var(--color-rule-bright)",
              color: frozen ? "#e6a33c" : "var(--color-dim)",
            }}
          >
            {frozen ? "frozen" : "freeze"}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Group title="inferred states">
          <table className="num w-full text-[11px]">
            <tbody>
              {INDEX_META.map((meta) => {
                const override = overrides[meta.key];
                const forced = override && override !== "auto";
                const level = forced
                  ? (override as Level)
                  : (s?.states[meta.key] ?? null);
                const conf = forced ? 1 : (s?.confidence[meta.key] ?? 0);
                const calibrating = s?.calibration.phase !== "ready";
                return (
                  <tr key={meta.key} className="align-middle">
                    <td className="py-[3px] pr-2" style={{ color: meta.color }}>
                      {meta.label}
                    </td>
                    <td className="text-dim w-[68px] py-[3px]">
                      {calibrating && !forced ? "calibrating" : (level ?? "—")}
                    </td>
                    <td className="w-full py-[3px]">
                      <Bar
                        value={calibrating && !forced ? 0 : conf}
                        color={meta.color}
                      />
                    </td>
                    <td className="text-dim w-[34px] py-[3px] text-right">
                      {calibrating && !forced ? "—" : conf.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Group>

        <Group title="derived measures">
          <dl className="num grid grid-cols-2 gap-x-4 gap-y-[3px] text-[11px]">
            <Stat
              label="blink rate"
              value={s ? `${s.blinks.blinkRate.toFixed(1)}/min` : "—"}
            />
            <Stat
              label="perclos"
              value={s ? `${(s.blinks.perclos * 100).toFixed(1)}%` : "—"}
              alarm={!!s && s.blinks.perclos > 0.3}
            />
            <Stat label="head yaw" value={s ? `${fmt(s.head.yaw, 1)}°` : "—"} />
            <Stat label="head pitch" value={s ? `${fmt(s.head.pitch, 1)}°` : "—"} />
            <Stat label="off-axis" value={s ? `${fmt(s.raw.offAxis, 1)}°` : "—"} />
            <Stat
              label="last closure"
              value={s ? `${s.blinks.lastClosureMs.toFixed(0)}ms` : "—"}
              alarm={!!s && s.blinks.longClosure}
            />
          </dl>

          <div className="border-rule mt-2 border-t pt-2">
            <div className="num text-faint mb-1 text-[10px] tracking-wide uppercase">
              index · raw · z
            </div>
            <table className="num w-full text-[11px]">
              <tbody>
                {INDEX_META.map((meta) => (
                  <tr key={meta.key}>
                    <td className="text-dim py-[2px] pr-2">{meta.label}</td>
                    <td className="text-fg w-[52px] py-[2px] text-right">
                      {s ? fmt(s.indices[meta.key as keyof typeof s.indices]) : "—"}
                    </td>
                    <td
                      className="w-[52px] py-[2px] text-right"
                      style={{ color: meta.color }}
                    >
                      {s?.z[meta.key] !== undefined ? signed(s.z[meta.key]) : "—"}
                    </td>
                    <td className="text-faint w-[52px] py-[2px] text-right">
                      {s?.ema[meta.key] !== undefined ? signed(s.ema[meta.key]) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="num text-faint mt-1 text-[10px]">
              columns: raw index · z-score · smoothed z
            </div>
          </div>
        </Group>

        <Group title="top blendshapes">
          {s && s.topBlendshapes.length > 0 ? (
            <ul className="num space-y-[3px] text-[11px]">
              {s.topBlendshapes.map((b) => (
                <li key={b.name} className="flex items-center gap-2">
                  <span className="text-dim w-[124px] shrink-0 truncate">
                    {humanizeBlendshape(b.name)}
                  </span>
                  <span className="flex-1">
                    <Bar value={b.score} color="#8a94a2" />
                  </span>
                  <span className="text-fg w-[38px] text-right">
                    {b.score.toFixed(3)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-faint text-[11px]">no face in frame</p>
          )}
        </Group>

        <Group title="manual override">
          <p className="text-faint mb-2 text-[10px] leading-relaxed">
            Forcing a state overrides the estimate and enters the prompt at
            confidence 1.00. This is the &ldquo;let the user correct it&rdquo;
            control, and the fallback when room lighting flattens the signal.
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {INDEX_META.map((meta) => (
              <label key={meta.key} className="num flex flex-col gap-1 text-[10px]">
                <span style={{ color: meta.color }}>{meta.label}</span>
                <select
                  value={overrides[meta.key] ?? "auto"}
                  onChange={(e) =>
                    onOverride(meta.key, e.target.value as Level | "auto")
                  }
                  className="border-rule-bright bg-panel-2 text-fg border px-1.5 py-1 text-[11px]"
                >
                  {OVERRIDE_OPTIONS.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </Group>

        <Group title="raw frame">
          <details>
            <summary className="num text-dim cursor-pointer text-[11px] select-none">
              52 blendshape values
            </summary>
            <div className="mt-2 flex items-center gap-2">
              <button
                onClick={copyFrame}
                className="num border-rule-bright text-dim hover:text-fg border px-2 py-0.5 text-[10px] uppercase"
              >
                {copied ? "copied" : "copy json"}
              </button>
              <span className="num text-faint text-[10px]">
                {s ? `${Object.keys(s.blendshapes).length} keys` : "—"}
              </span>
            </div>
            <pre className="num border-rule text-faint mt-2 max-h-64 overflow-auto border p-2 text-[10px] leading-[1.4]">
              {s ? JSON.stringify(s.blendshapes, null, 1) : "{}"}
            </pre>
          </details>
        </Group>
      </div>
    </section>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-rule border-b px-3 py-2.5 last:border-b-0">
      <h3 className="num text-faint mb-1.5 text-[10px] tracking-[0.14em] uppercase">
        {title}
      </h3>
      {children}
    </div>
  );
}

function Bar({ value, color }: { value: number; color: string }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <span className="block h-[3px] w-full bg-[#12151a]">
      <span
        className="meter-fill block h-full"
        style={{ width: `${pct}%`, background: color }}
      />
    </span>
  );
}

function Stat({
  label,
  value,
  alarm,
}: {
  label: string;
  value: string;
  alarm?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-dim">{label}</dt>
      <dd className={alarm ? "text-alarm" : "text-fg"}>{value}</dd>
    </div>
  );
}
