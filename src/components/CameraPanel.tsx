"use client";

/**
 * Camera feed, MediaPipe detect loop, and the tracking overlay.
 *
 * Client-only by construction: MediaPipe touches `window`, so the parent must
 * import this with `dynamic(..., { ssr: false })`. Frames never leave here.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NormalizedLandmark, FaceLandmarker } from "@mediapipe/tasks-vision";

import {
  DETECT_INTERVAL_MS,
  FaceEngine,
  ModelAssetError,
  MonotonicClock,
  boundingBox,
  createLandmarker,
  type Box,
} from "@/lib/face/landmarker";
import type { FaceSnapshot } from "@/lib/face/types";
import { NEUTRAL_COLOR, overlayLabel } from "@/lib/ui";

type Phase = "idle" | "requesting" | "loading" | "running" | "error";

interface CameraError {
  kind: "permission" | "no-camera" | "model" | "unknown";
  title: string;
  detail: string;
}

export interface ChannelState {
  /** true once the detect loop is actually running */
  active: boolean;
  /** short reason the channel is unavailable, for the chat panel to relay */
  unavailable: string | null;
}

interface Props {
  onSnapshot: (s: FaceSnapshot) => void;
  onChannelState?: (s: ChannelState) => void;
  onRecalibrateRef?: (fn: () => void) => void;
}

/** React state at 15Hz is wasteful; the panel is legible at 10Hz. */
const EMIT_INTERVAL_MS = 100;
const LOG_INTERVAL_MS = 1000;

export default function CameraPanel({
  onSnapshot,
  onChannelState,
  onRecalibrateRef,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const engineRef = useRef<FaceEngine>(new FaceEngine());
  const rafRef = useRef<number | null>(null);
  const lastBoxRef = useRef<Box | null>(null);
  // Latest-callback refs so the detect loop can call out without the effect
  // that owns the loop depending on prop identity.
  const snapshotCb = useRef(onSnapshot);
  const channelCb = useRef(onChannelState);
  useEffect(() => {
    snapshotCb.current = onSnapshot;
    channelCb.current = onChannelState;
  }, [onSnapshot, onChannelState]);

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<CameraError | null>(null);
  const [attempt, setAttempt] = useState(0);

  const recalibrate = useCallback(() => {
    engineRef.current.recalibrate();
    lastBoxRef.current = null;
  }, []);

  useEffect(() => {
    onRecalibrateRef?.(recalibrate);
  }, [onRecalibrateRef, recalibrate]);

  useEffect(() => {
    let cancelled = false;
    // Captured once so cleanup detaches the same element the effect attached to.
    const videoEl = videoRef.current;
    const clock = new MonotonicClock();
    let lastDetect = 0;
    let lastEmit = 0;
    let lastLog = 0;

    function fail(err: CameraError) {
      setError(err);
      setPhase("error");
      channelCb.current?.({ active: false, unavailable: err.title });
    }

    async function start() {
      setError(null);
      setPhase("requesting");
      channelCb.current?.({ active: false, unavailable: null });

      if (!navigator.mediaDevices?.getUserMedia) {
        fail({
          kind: "unknown",
          title: "camera unavailable",
          detail:
            "getUserMedia is not available. This page must be served from localhost or over HTTPS.",
        });
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: "user" },
          audio: false,
        });
      } catch (e) {
        fail(describeCameraError(e));
        return;
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          /* autoplay of a muted stream is allowed; a rejection here is benign */
        }
      }

      setPhase("loading");
      try {
        const landmarker = await createLandmarker();
        if (cancelled) {
          landmarker.close();
          return;
        }
        landmarkerRef.current = landmarker;
      } catch (e) {
        if (e instanceof ModelAssetError) {
          fail({ kind: "model", title: "model file not found", detail: e.message });
        } else {
          fail({
            kind: "unknown",
            title: "landmarker failed to load",
            detail:
              e instanceof Error
                ? e.message
                : "MediaPipe could not initialise in this browser.",
          });
        }
        return;
      }

      setPhase("running");
      channelCb.current?.({ active: true, unavailable: null });
      rafRef.current = requestAnimationFrame(loop);
    }

    function loop() {
      rafRef.current = requestAnimationFrame(loop);

      const video = videoRef.current;
      const landmarker = landmarkerRef.current;
      if (!video || !landmarker) return;
      // readyState < 2 means no frame data yet — detecting here throws.
      if (video.readyState < 2 || video.videoWidth === 0) return;

      const now = performance.now();
      if (now - lastDetect < DETECT_INTERVAL_MS) return;
      lastDetect = now;

      // detectForVideo demands strictly increasing timestamps.
      const t = clock.next(now);

      let landmarks: NormalizedLandmark[] | null = null;
      let snapshot: FaceSnapshot;
      try {
        const result = landmarker.detectForVideo(video, t);
        const out = engineRef.current.process(t, result);
        snapshot = out.snapshot;
        landmarks = out.landmarks;
      } catch {
        const out = engineRef.current.process(t, null);
        snapshot = out.snapshot;
      }

      draw(snapshot, landmarks);

      if (now - lastEmit >= EMIT_INTERVAL_MS) {
        lastEmit = now;
        snapshotCb.current(snapshot);
      }

      // Per-frame console output is unreadable. 1Hz is the useful rate.
      if (now - lastLog >= LOG_INTERVAL_MS) {
        lastLog = now;
        console.log("[face]", {
          t: Math.trunc(t),
          top: Object.fromEntries(
            snapshot.topBlendshapes.map((b) => [b.name, +b.score.toFixed(3)]),
          ),
          raw: snapshot.raw,
          z: snapshot.z,
          states: snapshot.states,
          confidence: snapshot.confidence,
          perclos: +snapshot.blinks.perclos.toFixed(3),
          blinkRate: +snapshot.blinks.blinkRate.toFixed(1),
        });
      }
    }

    function draw(snapshot: FaceSnapshot, landmarks: NormalizedLandmark[] | null) {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (!canvas || !video) return;
      if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
      if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (landmarks) {
        lastBoxRef.current = boundingBox(landmarks, canvas.width, canvas.height);
      }
      const box = lastBoxRef.current;
      if (!box) return;

      // Mirroring: the *video* is CSS-mirrored so it feels like a mirror. The
      // canvas is not — instead x is flipped here, once, so overlay text still
      // reads left-to-right. Exactly one of these two approaches is in force.
      const x = canvas.width - (box.x + box.w);
      const { text, color } = overlayLabel(snapshot);
      const stale = snapshot.faceLost;
      ctx.strokeStyle = stale ? NEUTRAL_COLOR : color;
      ctx.globalAlpha = stale ? 0.45 : 1;
      ctx.lineWidth = 2;
      ctx.setLineDash(stale ? [6, 6] : []);
      ctx.strokeRect(x, box.y, box.w, box.h);
      ctx.setLineDash([]);

      // Corner ticks — reads as a reticle rather than a photo-app face box.
      const tick = Math.min(box.w, box.h) * 0.16;
      ctx.lineWidth = 3;
      for (const [cx, cy, dx, dy] of [
        [x, box.y, 1, 1],
        [x + box.w, box.y, -1, 1],
        [x, box.y + box.h, 1, -1],
        [x + box.w, box.y + box.h, -1, -1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(cx + dx * tick, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + dy * tick);
        ctx.stroke();
      }

      const fontSize = Math.max(13, canvas.width * 0.026);
      ctx.font = `${fontSize}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textBaseline = "alphabetic";
      const metrics = ctx.measureText(text);
      const labelY = Math.max(box.y - 8, fontSize + 6);
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = "#07080a";
      ctx.fillRect(x - 2, labelY - fontSize, metrics.width + 10, fontSize + 6);
      ctx.globalAlpha = stale ? 0.6 : 1;
      ctx.fillStyle = stale ? NEUTRAL_COLOR : color;
      ctx.fillText(text, x + 3, labelY);
      ctx.globalAlpha = 1;
    }

    start();

    return () => {
      cancelled = true;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      // Without stopping every track the camera light stays on after
      // navigation, and reviewers notice.
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      if (videoEl) videoEl.srcObject = null;
    };
  }, [attempt]);

  const retry = () => setAttempt((a) => a + 1);

  return (
    <div className="border-rule relative aspect-4/3 w-full overflow-hidden border bg-black">
      <video
        ref={videoRef}
        playsInline
        muted
        aria-label="Webcam feed. Processed entirely in this browser."
        className="h-full w-full -scale-x-100 object-cover"
      />
      {/* Purely decorative: every value drawn here is also in the debug panel
          as text, so there is nothing to expose to assistive tech. */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
      />

      {phase !== "running" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ink/92 p-6 text-center">
          {error ? (
            <>
              <div className="num text-alarm text-[12px] tracking-wide uppercase">
                {error.title}
              </div>
              <p className="text-dim max-w-[42ch] text-[12px] leading-relaxed">
                {error.detail}
              </p>
              <button
                onClick={retry}
                className="num border-rule-bright text-fg hover:border-attention mt-1 border px-3 py-1.5 text-[11px] tracking-wide uppercase"
              >
                retry camera
              </button>
            </>
          ) : (
            <>
              <div className="num text-dim text-[12px] tracking-wide uppercase">
                {phase === "loading" ? "loading landmarker" : "awaiting camera"}
              </div>
              <p className="text-faint max-w-[38ch] text-[12px] leading-relaxed">
                {phase === "loading"
                  ? "Model and WASM are served locally, not from a CDN."
                  : "Grant camera access to start the face channel. Nothing is uploaded."}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function describeCameraError(e: unknown): CameraError {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return {
      kind: "permission",
      title: "camera permission denied",
      detail:
        "The face channel is off. Chat still works — both columns will simply return the same unadapted answer.",
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return {
      kind: "no-camera",
      title: "no camera found",
      detail: "No video input device is available on this machine.",
    };
  }
  return {
    kind: "unknown",
    title: "camera failed to start",
    detail: e instanceof Error ? e.message : "Unrecognised getUserMedia failure.",
  };
}
