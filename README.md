# NeuroPrompt

A chat interface that reads your face through the webcam, infers a few things
about how you're following along, and quietly adapts how the assistant
writes — then shows you, side by side, what it would have said otherwise.

The point isn't the adaptation. It's that you can see the whole chain: the raw
blendshapes coming off the camera, the per-person calibration, the confidence
on every label, and the exact sentences injected into the system prompt. Both
columns get the identical question. Only the right one gets the state.

```
┌─ camera ────────┬─ without face context ─┬─ with face context ─┬─ debug ──┐
│  [face + box]   │                        │                     │ states   │
│                 │  React 18 deliberately │  React 18 mounts,   │ measures │
│  effort  0.82   │  mounts, unmounts and  │  unmounts and       │ top-8 bs │
│  fatigue 0.71   │  remounts components   │  remounts in dev.   │ raw json │
│  ...            │  in development ...    │  (69 words)         │ override │
│                 │  (192 words)           │                     │          │
└─────────────────┴────────────────────────┴─────────────────────┴──────────┘
```

That example is real output, not a mockup — same question, one turn, with
`fatigue: high` and `attention: low` on the wire.

## Quick start

Requires Node 20+ and a webcam.

```bash
npm install
npm run setup:assets          # copies MediaPipe WASM out of node_modules and
                              # downloads the face landmarker model into public/
cp .env.example .env.local    # add your key from console.anthropic.com
npm run dev
```

Open http://localhost:3000, grant camera access, and sit still for 20 seconds
while it calibrates.

`getUserMedia` requires `localhost` or HTTPS. `npm run dev` on localhost is
fine; serving over a LAN IP to demo from a phone is not.

The model and WASM bundle are served from `public/` rather than a CDN, and are
gitignored as generated binaries (~23 MB). If you skip `setup:assets` you get
an explicit message naming the command, not an opaque WASM abort.

## What crosses the network

Nothing from the camera. MediaPipe runs in the browser via WebAssembly. No
video frame, no image, and no landmark array is ever sent anywhere.

When you send a chat message the request body carries the derived state
*labels* and their confidences, and nothing else:

```json
{
  "query": "Why does my useEffect run twice in development?",
  "sources": [{
    "name": "face",
    "states":     { "fatigue": "high", "attention": "low" },
    "confidence": { "fatigue": 0.82,   "attention": 0.71  },
    "dwell":      { "fatigue": true,   "attention": true  }
  }]
}
```

No blendshape floats. Raw numbers in a prompt only invite the model to
confabulate meaning from figures it has no grounding for.

Your API key is read server-side in the route handler and never reaches the
browser.

## Measured vs inferred

The interface keeps these apart, and so does the vocabulary.

**Measured** — brow furrow, eye closure, head yaw and pitch, blink rate,
PERCLOS, and all 52 raw blendshapes. These are numbers off a model.

**Inferred** — effort, confusion, valence, fatigue, attention. These are
guesses, they are labelled as guesses, and every one of them carries a
confidence number wherever it appears.

The word "emotion" appears nowhere in the interface, because that isn't what
this measures. A furrowed brow is a furrowed brow.

Every inference is calibrated per person. A raw furrow value of 0.4 is
meaningless across faces — some people rest with a permanently knitted brow —
so the first 20 seconds build a baseline and every later value is a z-score
against that subject's own distribution. Nothing is labelled until it finishes.

## How it works

```
MediaPipe FaceLandmarker  →  52 blendshapes + 4x4 head transform
        │
        ├─ features.ts     raw measures → five indices
        ├─ blinks.ts       closure state machine → rate, PERCLOS, microsleeps
        ├─ calibrator.ts   20s baseline → per-subject z-scores
        ├─ tracker.ts      EMA + hysteresis + dwell → stable labels
        └─ directives.ts   labels → behavioural prompt lines
                                    │
                       ┌────────────┴────────────┐
              system: BASE            system: BASE + directives
                       └──────── two concurrent calls ────────┘
```

Three details worth knowing:

**The blink meter is the most defensible signal here.** It needs no expression
from you at all — it works on a completely still face. Closure detection uses
two thresholds (enter 0.55, leave 0.35), because a single threshold
double-counts every time the signal rattles across the line mid-blink. Rate and
PERCLOS are reported together, since a low rate with short closures is focus
and a high rate with long closures is fading, and neither number alone can tell
those apart. Closures over 500ms are microsleep candidates and are counted
separately.

**Directives are behavioural, never descriptive.** "The user looks tired"
invites the model to comment on it. "Lead with the conclusion, be brief" does
not. The preamble states outright that these are uncertain estimates and that
the adaptation must be silent. If a response ever mentions the camera, the bug
is in `directives.ts`, not the UI.

**Labels are engineered not to flicker.** After calibration a motionless
subject's z-scores are standard normal by construction, so they cross any fixed
threshold constantly. See below.

## The stillness problem

Measured over 8 seeds, thresholding z-scores with an immediate commit relabels
**~41 times per two motionless minutes** across the five channels. On screen
that looks broken, and it spams the API.

The fix is dwell implemented as a *commit gate* rather than a post-hoc flag: a
candidate level must survive a full second before it is published. That
measures **zero** changes over the same two minutes, at the cost of 1.13s
latency on a genuinely sustained shift.

This is asserted, not eyeballed — a flicker every ten seconds is easy to miss
by eye, and everything downstream inherits the problem:

```bash
npm test    # 18 checks; the one that matters is
            # "tracker: a motionless subject does not flicker"
```

Also covered: long closures never increment the blink rate, a noisy closure
isn't double-counted, pausing calibration preserves progress instead of
restarting it, a motionless baseline can't produce explosive z-scores,
hysteresis holds a label above the exit threshold, and no directive text
mentions the camera or your expression.

## Controls

| | |
|---|---|
| **freeze** | Pauses the debug panel without pausing detection, so you can actually read the numbers while a face is moving. |
| **recal** | Restarts the 20-second baseline. |
| **override** | Forces any state to low/medium/high, entering the prompt at confidence 1.00. This is the "let the user correct the estimate" commitment — and the fallback when room lighting flattens the signal. |

## Project layout

```
src/
  app/
    page.tsx                 split-pane layout
    api/chat/route.ts        two concurrent calls, baseline + adapted
  components/
    CameraPanel.tsx          video, detect loop, tracking overlay
    DebugPanel.tsx           live numeric readout
    ChatPanel.tsx            input + dual response columns
    StateBadges.tsx          inferred states with confidence
  lib/face/
    landmarker.ts            MediaPipe init + per-frame pipeline
    features.ts              blendshapes → raw indices
    blinks.ts                blink state machine, PERCLOS, rate
    calibrator.ts            per-subject z-scoring
    tracker.ts               hysteresis + EMA + dwell
    directives.ts            state → prompt text
    pipeline.test.ts         state layer tests
```

`build.md` is the original build spec this was written against, under the
working name NeuroPrompt.

## Limitations

Worth being blunt about, since the failure mode of this kind of project is
overclaiming.

- **These are guesses.** Facial action units correlate loosely with cognitive
  state. A furrowed brow means concentration, or bright sunlight, or a
  headache. The confidence numbers are a model's self-report, not a
  calibrated probability of being right.
- **Lighting dominates.** Flat or dim lighting compresses blendshape range and
  the whole thing goes quiet. That's why manual override exists.
- **One person, one session.** The baseline is per-page-load. Swap subjects and
  you must recalibrate.
- **PERCLOS is the only measure here with real published validation** behind
  it, from driving-safety research. The other four indices are reasonable
  combinations of action units, not validated instruments.
- **Not a medical or diagnostic tool**, and not suitable for any assessment of
  a person.

## Extending it

The state shape is deliberately generic — `Record<string, Level>` plus a
parallel confidence map — and `directives.ts` takes a *list* of sources rather
than one state map. Adding a second sensor means appending an entry to that
list; the chat route never learns any sensor's vocabulary.

An EEG channel is the intended next one, as a separate Python service (scipy
does the signal processing). It's meant as a **contrast** display: the two
channels shown side by side with their agreement reported, never averaged into
a single number. The layout holds a slot for it.

## Stack

Next.js 16 (App Router) · TypeScript · Tailwind v4 ·
[`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision)
· [`@anthropic-ai/sdk`](https://www.npmjs.com/package/@anthropic-ai/sdk),
calling Claude Haiku 4.5 — latency reads as brokenness in a live demo, and
every turn costs two calls.
