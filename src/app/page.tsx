"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";

import ChatPanel from "@/components/ChatPanel";
import DebugPanel from "@/components/DebugPanel";
import StateBadges from "@/components/StateBadges";
import type { ChannelState } from "@/components/CameraPanel";
import type { FaceSnapshot, Level, StateSource } from "@/lib/face/types";
import { dominantState, metaFor } from "@/lib/ui";

// MediaPipe touches `window`, so the camera panel can never be server-rendered.
const CameraPanel = dynamic(() => import("@/components/CameraPanel"), {
  ssr: false,
  loading: () => (
    <div className="border-rule num text-faint flex aspect-4/3 w-full items-center justify-center border text-[11px]">
      loading camera module
    </div>
  ),
});

export default function Home() {
  const [snapshot, setSnapshot] = useState<FaceSnapshot | null>(null);
  const [overrides, setOverrides] = useState<Record<string, Level | "auto">>({});
  const [channel, setChannel] = useState<ChannelState>({
    active: false,
    unavailable: null,
  });
  const [debugOpen, setDebugOpen] = useState(true);

  const snapshotRef = useRef<FaceSnapshot | null>(null);
  const overridesRef = useRef(overrides);
  const recalibrateRef = useRef<() => void>(() => {});

  // buildSources runs at send time, outside render, so it reads the latest
  // overrides from a ref rather than closing over a stale render's copy.
  useEffect(() => {
    overridesRef.current = overrides;
  }, [overrides]);

  const handleSnapshot = useCallback((s: FaceSnapshot) => {
    snapshotRef.current = s;
    setSnapshot(s);
  }, []);

  const handleChannelState = useCallback((s: ChannelState) => setChannel(s), []);

  const captureRecalibrate = useCallback((fn: () => void) => {
    recalibrateRef.current = fn;
  }, []);

  const setOverride = useCallback((key: string, value: Level | "auto") => {
    setOverrides((o) => ({ ...o, [key]: value }));
  }, []);

  /**
   * Built at send time. One entry per sensor channel — the EEG service will
   * append a second one here and nothing downstream needs to change.
   */
  const buildSources = useCallback((): StateSource[] => {
    const s = snapshotRef.current;
    const calibrated = s?.calibration.phase === "ready";
    return [
      {
        name: "face",
        states: calibrated ? s.states : {},
        confidence: calibrated ? s.confidence : {},
        dwell: calibrated ? s.dwell : {},
        overrides: overridesRef.current,
      },
    ];
  }, []);

  const dom = snapshot ? dominantState(snapshot.states, snapshot.confidence) : null;

  return (
    <div className="flex h-full flex-col">
      <header className="border-rule flex flex-wrap items-baseline gap-x-5 gap-y-1 border-b px-4 py-2.5">
        <h1 className="num text-fg text-[12px] tracking-[0.18em] uppercase">
          neuroprompt
        </h1>
        <span className="num text-faint text-[10px] tracking-wide uppercase">
          face channel
        </span>
        <span className="text-faint text-[11px]">
          All video and landmark processing runs in this browser. Only state
          labels are sent, and only when you send a message.
        </span>
        <div className="num ml-auto flex items-center gap-4 text-[10px]">
          <Readout
            label="channel"
            value={channel.active ? "face · live" : "face · off"}
            color={channel.active ? "#46c9a0" : "#79828e"}
          />
          <Readout
            label="baseline"
            value={
              snapshot?.calibration.phase === "ready"
                ? "ready"
                : `${Math.ceil((snapshot?.calibration.remainingMs ?? 20000) / 1000)}s`
            }
            color={snapshot?.calibration.phase === "ready" ? "#46c9a0" : "#e6a33c"}
          />
          <Readout
            label="dominant"
            value={dom ? `${dom.key} ${dom.confidence.toFixed(2)}` : "neutral"}
            color={dom ? metaFor(dom.key).color : "#79828e"}
          />
          <button
            onClick={() => setDebugOpen((d) => !d)}
            aria-pressed={debugOpen}
            className="border-rule-bright text-dim hover:text-fg hover:border-attention border px-2 py-0.5 uppercase"
          >
            debug
          </button>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-2 p-2 lg:grid-cols-[minmax(320px,26fr)_minmax(0,44fr)] xl:grid-cols-[minmax(320px,26fr)_minmax(0,44fr)_minmax(300px,26fr)]">
        <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          <CameraPanel
            onSnapshot={handleSnapshot}
            onChannelState={handleChannelState}
            onRecalibrateRef={captureRecalibrate}
          />

          {snapshot?.multipleFaces && (
            <p className="num text-alarm border-rule border px-3 py-2 text-[10px]">
              more than one face in frame — tracking the largest
            </p>
          )}

          <StateBadges snapshot={snapshot} overrides={overrides} />

          {/* Room held for the EEG channel. It arrives as a separate Python
              service and will be shown alongside, never averaged in. */}
          <section
            aria-label="EEG channel"
            className="border-rule text-faint border border-dashed px-3 py-2.5"
          >
            <div className="num flex items-baseline justify-between text-[11px]">
              <span className="tracking-[0.14em] uppercase">eeg</span>
              <span className="text-[10px]">not connected</span>
            </div>
            <p className="mt-1 text-[10px] leading-relaxed">
              Second sensor column. Shown side by side with the face channel and
              their agreement reported — the two are never fused into one number.
            </p>
          </section>
        </div>

        <div className="min-h-0">
          <ChatPanel
            buildSources={buildSources}
            faceUnavailable={channel.unavailable}
          />
        </div>

        {/* Third column at xl; below that it drops to a full-width row rather
            than being squeezed to unreadable. */}
        <div
          className={
            debugOpen ? "min-h-0 lg:col-span-2 xl:col-span-1" : "hidden"
          }
        >
          <DebugPanel
            snapshot={snapshot}
            overrides={overrides}
            onOverride={setOverride}
            onRecalibrate={() => recalibrateRef.current()}
          />
        </div>
      </main>
    </div>
  );
}

function Readout({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color: string;
}) {
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-faint uppercase">{label}</span>
      <span style={{ color }}>{value}</span>
    </span>
  );
}
