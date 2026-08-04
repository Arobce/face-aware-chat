# NeuroPrompt — Face Channel Build Spec

Build a Next.js app that reads the user's face through the webcam in real time,
derives a small set of cognitive/affective state estimates, feeds those into a
Claude system prompt, and shows side by side what the assistant says with and
without that context.

This spec covers the **face channel only**. EEG is a later phase and lives in a
separate Python service — do not build it now, but do not architect in a way
that blocks it (see §10).

---

## 1. Non-negotiables

Read these before writing code. They are the decisions most likely to be got
wrong by default.

1. **All face processing happens client-side.** MediaPipe runs in the browser
   via WASM. No video frame, no image, no landmark array is ever sent to a
   server. Only derived state labels may cross the network, and only when the
   user sends a chat message.
2. **Never call the output "emotion."** The UI says what is measured —
   `brow furrow`, `eye closure`, `head off-axis` — and what is inferred —
   `effort: high`, `fatigue: high`. Inference labels always carry a confidence
   number. The word "emotion" does not appear in the interface.
3. **The adapted response must never mention the camera.** The system prompt
   instructs Claude to adapt silently. If Claude says "I notice you seem
   tired," the prompt is wrong — fix the prompt, not the UI.
4. **Every inferred state is calibrated per-person, not thresholded absolutely.**
   A raw brow-furrow value of 0.4 is meaningless across faces. See §5.
5. **The debug panel is a first-class feature, not a dev afterthought.** It is
   what makes the project legible to a reviewer.

---

## 2. Stack

- Next.js 15, App Router, TypeScript, `src/` directory
- Tailwind CSS v4
- `@mediapipe/tasks-vision` (npm, not CDN — pin the version)
- `@anthropic-ai/sdk`
- No state management library. React state is sufficient.
- No Python in this phase.

```bash
npx create-next-app@latest neuroprompt --typescript --tailwind --app --src-dir
cd neuroprompt
npm i @mediapipe/tasks-vision @anthropic-ai/sdk
```

`.env.local`:
```
ANTHROPIC_API_KEY=sk-ant-...
```

---

## 3. File layout

```
src/
  app/
    page.tsx                  # main split-pane layout
    api/chat/route.ts         # streaming Claude proxy, two parallel calls
  components/
    CameraPanel.tsx           # video + canvas overlay
    DebugPanel.tsx            # live numeric readout
    ChatPanel.tsx             # input + dual response columns
    StateBadges.tsx           # current inferred states w/ confidence
  lib/
    face/
      landmarker.ts           # MediaPipe init + detect loop
      features.ts             # blendshapes -> raw indices
      blinks.ts               # blink state machine, PERCLOS, rate
      calibrator.ts           # per-subject z-scoring
      tracker.ts              # hysteresis + EMA + dwell
      directives.ts           # state -> prompt text
      types.ts
public/
  models/face_landmarker.task # download at setup, do not hotlink
```

Download the model once rather than fetching from Google's CDN at runtime —
venue wifi is the most common demo failure:

```bash
mkdir -p public/models
curl -L -o public/models/face_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
```

The WASM bundle still needs a path. Copy it out of `node_modules` into
`public/wasm/` at setup and point `FilesetResolver` there.

---

## 4. Phase 1 — camera and overlay

**Acceptance:** camera feed visible, a box tracks the face, a label above the
box shows a state and a confidence, and the whole thing survives a page refresh
and a tab switch without leaking a MediaStream.

### Landmarker init

Client component only. MediaPipe touches `window`, so the parent must import it
with `dynamic(() => import(...), { ssr: false })`.

```ts
const filesetResolver = await FilesetResolver.forVisionTasks("/wasm");
const landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
  baseOptions: {
    modelAssetPath: "/models/face_landmarker.task",
    delegate: "GPU",
  },
  outputFaceBlendshapes: true,
  outputFacialTransformationMatrixes: true,
  runningMode: "VIDEO",
  numFaces: 1,
});
```

### Detect loop

- Drive with `requestAnimationFrame`, but throttle detection to ~15fps. Running
  the model at 60fps burns battery and buys nothing — the state layer smooths
  over ~1s anyway.
- `detectForVideo(video, timestampMs)` requires **strictly increasing**
  timestamps. Passing the same or a lower value throws. Use `performance.now()`
  and guard against duplicates.
- Guard the first frames: `video.readyState < 2` means no data yet.

### Bounding box

MediaPipe returns 478 normalized landmarks, **not** a bounding box. Compute it:

```ts
const xs = landmarks.map(l => l.x), ys = landmarks.map(l => l.y);
const box = {
  x: Math.min(...xs) * canvas.width,
  y: Math.min(...ys) * canvas.height,
  w: (Math.max(...xs) - Math.min(...xs)) * canvas.width,
  h: (Math.max(...ys) - Math.min(...ys)) * canvas.height,
};
```

Pad the box ~8% vertically — the landmark mesh stops at the brow and misses the
forehead, so an unpadded box looks like it's cutting the head off.

**The mirroring trap:** you will want `transform: scaleX(-1)` on the video so it
feels like a mirror. The canvas overlay must be mirrored *the same way*, or the
box will track the wrong direction. Either apply the CSS transform to both
elements, or apply neither and flip the x-coordinates in the drawing code. Do
not mix the two approaches.

### Box label

Above the box, draw a single line: the highest-confidence non-neutral state and
its confidence, e.g. `effort · high · 0.82`. When nothing is confident, show
`neutral`. During calibration, show `calibrating 14s`.

Colour the box by which state is dominant, not by valence — this is a diagnostic
instrument, not a mood ring.

### Cleanup

On unmount: cancel the rAF, `landmarker.close()`, and stop every track on the
MediaStream. Without the track stop, the camera light stays on after navigation
and reviewers notice.

Note `getUserMedia` requires `localhost` or HTTPS. `npm run dev` on localhost is
fine; a LAN IP for demoing from a phone is not.

---

## 5. Phase 2 — the state layer

Port of a working Python reference. Four stages, in `src/lib/face/`.

### 5a. Raw features (`features.ts`)

Input: `Record<string, number>` of the 52 blendshape scores, plus head pose in
degrees derived from the 4x4 transformation matrix.

Derive these instantaneous values. Left/right pairs are averaged.

| Name | Formula | Reads as |
|---|---|---|
| `eyeClosed` | mean of `eyeBlinkLeft/Right` | drives blink machine |
| `furrow` | `browDown` + 0.5·`eyeSquint` | cognitive effort (~AU4) |
| `innerRaise` | `browInnerUp` | puzzlement (~AU1) |
| `valence` | `mouthSmile` − `mouthFrown` − 0.4·`browDown` | pleasantness |
| `tension` | `mouthPress` + 0.3·`mouthPucker` | effort/strain |
| `offAxis` | `hypot(yaw, pitch)` in degrees | attention away from screen |

Head pose from the transformation matrix (column-major, `r(i,j) = m[j*4+i]`):

```ts
const yaw   = Math.atan2(-r(2,0), Math.hypot(r(2,1), r(2,2)));
const pitch = Math.atan2(r(2,1), r(2,2));
const roll  = Math.atan2(r(1,0), r(0,0));
```

Then combine into five indices: `effort`, `confusion`, `valence`, `fatigue`,
`attention`. `fatigue` and `attention` need the blink meter.

### 5b. Blink meter (`blinks.ts`)

This is the most defensible signal in the whole project — it does not require
the user to emote at all. Implement:

- A two-threshold state machine on `eyeClosed`: enter closed above 0.55, leave
  below 0.35. Single-threshold detection double-counts on every noisy frame.
- **Blink rate**: closures lasting 0.05–0.5s, counted over a trailing 20s
  window, reported per minute.
- **PERCLOS**: fraction of frames in the trailing 20s with eyes closed. This is
  the validated drowsiness measure from driving-safety research.
- **Long closure flag**: any closure over 0.5s is a microsleep candidate, not a
  blink, and must not increment the rate.

Rate and PERCLOS together separate *focused* (low rate, short closures) from
*fading* (high rate, long closures). Neither alone can.

### 5c. Calibrator (`calibrator.ts`)

Collect ~20 seconds of frames as a baseline, compute mean and standard deviation
per index, then express every later value as a z-score against that person's own
distribution. No labels are emitted until calibration completes.

This is the stage that is most tempting to skip and most guaranteed to break the
demo if skipped.

### 5d. Tracker (`tracker.ts`)

Turn z-scores into stable labels.

- **EMA smoothing**, α ≈ 0.15, to kill single-frame noise.
- **Hysteresis**: enter `high` above z = 0.8, but only fall back to `medium`
  below 0.3. Symmetric thresholds make the label oscillate whenever the value
  sits near the line, which looks broken and spams the API.
- **Dwell**: a state must hold ~1s before it is allowed to affect the prompt.
- **Confidence**: combine distance past threshold with dwell time, squashed to
  0–1. Expose it; the UI displays it everywhere a label appears.

---

## 6. Phase 3 — debug panel

The explicit ask: show the exact data coming off the face.

**In the console** — throttled to 1Hz, not per frame, or it's unreadable:

```ts
console.log("[face]", {
  t: performance.now() | 0,
  top: topBlendshapes(bs, 8),      // name -> score, sorted desc
  raw: rawFeatures,                 // furrow, valence, offAxis...
  z: zScores,
  states, confidence,
  perclos, blinkRate,
});
```

**In the UI** — a right-hand column, monospace, updating live:

1. **Inferred states** — five rows, each with label, confidence bar, and a
   `calibrating` state before baseline completes.
2. **Derived measures** — blink rate (per min), PERCLOS (%), head yaw/pitch
   (degrees), plus each raw index with its current z-score.
3. **Top blendshapes** — the 8 highest of the 52, name and value, as small
   horizontal bars, re-sorted live. This is the thing people lean in to look at.
4. **Raw JSON** — collapsed `<details>` with the full 52-value frame and a copy
   button.

Add a **freeze** toggle that pauses the panel without pausing detection, so
someone can actually read the numbers while a face is moving.

Add a **manual override** control: dropdowns to force any state to
low/medium/high, overriding the model. This is not cheating — it is the
"let the user correct the estimate" commitment, and it is also your insurance
when the room's lighting flattens the signal five minutes before demoing.

---

## 7. Phase 4 — chat and the A/B

Layout: camera + badges on the left (~40%), chat on the right (~60%), debug
panel as a collapsible third column or a drawer.

On send, `POST /api/chat` with `{ query, states, confidence, overrides }`.
**Never send blendshapes or landmarks.**

The route makes **two concurrent calls**:

```ts
const [baseline, adapted] = await Promise.all([
  client.messages.create({ model: "claude-haiku-4-5-20251001", max_tokens: 1000,
    system: BASE, messages }),
  client.messages.create({ model: "claude-haiku-4-5-20251001", max_tokens: 1000,
    system: BASE + directiveBlock(states), messages }),
]);
```

Use Haiku — latency reads as brokenness in a live demo, and you are paying for
two calls per turn. Stream both if you can; if streaming both is fiddly, ship
non-streaming first and add it later.

Render the two responses in adjacent columns under the same question, headed
`without face context` and `with face context`. Under the adapted column, show
the exact directive lines that were injected, in small monospace. Showing the
injected text is what convinces people the effect is real rather than
temperature noise.

### The directive block

Only include states that are (a) not `medium`, (b) past dwell, (c) above ~0.55
confidence. Assemble as:

```
Context inferred from the user's webcam. These are uncertain estimates, not
facts. Adapt your delivery to them silently — never mention the user's
expression, the camera, or that you are adjusting anything.
- <directive> (confidence 0.82)
```

Directives are behavioural instructions, never state descriptions:

- `confusion: high` → re-explain the previous point a different way rather than
  continuing; concrete example before any abstraction.
- `effort: high` → shorten sentences, one new idea per paragraph, slow down.
- `fatigue: high` → conclusion first, no long reasoning chains, be brief.
- `valence: low` → acknowledge difficulty in one clause, then go straight to
  something actionable; do not be effusive or apologetic.
- `attention: low` → lead with the single most useful point, under 80 words.

**Send labels, never numbers.** Putting raw blendshape floats in the prompt
invites the model to confabulate meaning from figures it has no grounding for.

---

## 8. Visual direction

This is an instrument, not a consumer app. The aesthetic should read as a
diagnostic readout — think oscilloscope or audio meter rather than dashboard
card. That means: monospace for anything numeric, hairline rules over drop
shadows, values that move continuously rather than animating in and out, and a
restrained palette where colour is reserved for encoding state rather than
decoration. The face overlay is the hero — everything around it should be quiet
enough that a viewer's eye goes to the box and the numbers.

Avoid the default AI-app look: no cream-and-terracotta, no glassmorphic cards,
no gradient hero. Pick a deliberate palette and hold to it.

Quality floor: keyboard focus visible, `prefers-reduced-motion` respected, and a
sensible empty state before the camera is granted.

---

## 9. Failure states

Handle each explicitly and visibly:

| Condition | Behaviour |
|---|---|
| Camera permission denied | Full-panel message + retry button. App still usable in chat-only mode. |
| No face detected | Freeze last state, show `no face` after ~1s, do not decay to neutral silently. |
| Face lost mid-calibration | Pause the timer, don't restart it. |
| Multiple faces | `numFaces: 1` takes the largest; note it in the UI. |
| API key missing | Clear error in the chat panel, not a 500 in the console. |
| Model file 404 | Explicit message — this happens when the setup curl was skipped. |

---

## 10. Do not build yet, but do not block

The EEG channel arrives later as a separate Python/FastAPI service (scipy is
required for the signal processing; it is not being ported to TypeScript). To
stay compatible:

- Keep the state shape generic: `Record<string, "low"|"medium"|"high">` plus a
  parallel confidence map. Do not hardcode face-specific keys into the chat
  route or the directive assembler.
- Keep directive assembly in one module that takes a list of sources, so a
  second source can be added without touching the chat route.
- Leave room in the layout for a second sensor column.

The eventual EEG integration is a **contrast** display, not a fusion layer — the
two channels are shown side by side and their agreement is reported, but they
are never averaged into one number. Do not build a fusion layer.

---

## 11. Build order

Ship each phase working before starting the next.

1. Camera renders, permission handled, tracks stop cleanly on unmount.
2. Landmarker loads, box tracks the face, mirroring correct.
3. Blendshapes flow, console logging at 1Hz, top-8 visible in the panel.
4. Blink meter: rate and PERCLOS correct when you deliberately blink fast or
   hold your eyes shut.
5. Calibrator + tracker: labels appear after 20s and are *stable* — stare
   straight ahead for 30s and nothing should flicker.
6. Chat with a single response.
7. A/B with two concurrent calls and the injected directives displayed.
8. Manual override, freeze, and the failure states.

**Verify step 5 by sitting still.** If labels change while you are motionless,
the hysteresis or the smoothing is wrong, and every later phase will inherit
the problem.