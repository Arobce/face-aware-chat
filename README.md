# NeuroPrompt — face channel

Reads the user's face through the webcam in real time, derives a small set of
cognitive/affective state estimates, feeds those into a Claude system prompt,
and shows side by side what the assistant says with and without that context.

This is the face channel only. EEG arrives later as a separate Python service
and is shown alongside, never fused in.

## Setup

```bash
npm install
npm run setup:assets          # copies MediaPipe WASM out of node_modules,
                              # downloads face_landmarker.task into public/
cp .env.example .env.local    # then add your ANTHROPIC_API_KEY
npm run dev
```

Both the model and the WASM bundle are served from `public/` rather than
Google's CDN. Venue wifi is the most common demo failure.

`getUserMedia` requires `localhost` or HTTPS — `npm run dev` on localhost is
fine, a LAN IP for demoing off a phone is not.

## What crosses the network

Nothing from the camera. MediaPipe runs in the browser via WASM; no frame, no
image, and no landmark array is ever sent to a server. When you send a chat
message the request body carries the derived state *labels* and their
confidences, and nothing else — no blendshape floats, which would only invite
the model to confabulate meaning from figures it has no grounding for.

## What is measured vs what is inferred

The panel keeps these apart, and so does the copy. **Measured**: brow furrow,
eye closure, head yaw/pitch, the 52 raw blendshapes. **Inferred**: effort,
confusion, valence, fatigue, attention — each of which always carries a
confidence number. None of it is called "emotion", because none of it is.

Every inference is calibrated per person. A raw furrow of 0.4 is meaningless
across faces, so the first ~20 seconds build a baseline and every later value
is a z-score against that subject's own distribution. Nothing is labelled until
the baseline completes.

## Pipeline

```
blendshapes + head pose   features.ts    raw indices
        -> blink meter    blinks.ts      rate, PERCLOS, long closures
        -> calibrator     calibrator.ts  20s baseline, per-subject z-scores
        -> tracker        tracker.ts     EMA, hysteresis, dwell -> labels
        -> directives     directives.ts  labels -> behavioural prompt lines
```

`directives.ts` takes a *list* of sources. Adding the EEG channel means
appending an entry to that list; the chat route never learns any sensor's
vocabulary.

## Verifying it works

```bash
npm test
```

The check that matters is `tracker: a motionless subject does not flicker`.
After calibration a still subject's z-scores are standard normal by
construction, so raw thresholding relabels about 40 times per two motionless
minutes. EMA plus hysteresis plus a one-second dwell **commit gate** takes that
to zero. If labels churn while you sit still everything downstream inherits the
problem, so it is asserted rather than eyeballed.

Then verify by hand, in this order:

1. Camera renders, permission handled, the light goes out on unmount.
2. Box tracks the face, mirroring correct.
3. Blendshapes flow, `[face]` console logging at 1Hz, top-8 in the panel.
4. Blink meter: blink fast, then hold your eyes shut — rate should rise, then
   stop counting while PERCLOS climbs.
5. Labels appear after 20s and hold steady through a 30-second stare.
6. Chat returns a single response.
7. A/B: two concurrent calls, injected directives shown under the right column.
8. Manual override, freeze, and the failure states.

## Controls

- **freeze** — pauses the debug panel without pausing detection, so you can
  read the numbers while a face is moving.
- **recal** — restarts the 20-second baseline.
- **manual override** — forces any state to low/medium/high. This is the "let
  the user correct the estimate" commitment, and the fallback for when room
  lighting flattens the signal five minutes before demoing.
