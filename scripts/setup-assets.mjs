/**
 * Copies the MediaPipe WASM bundle out of node_modules and downloads the
 * face landmarker model into public/. Both are served locally on purpose:
 * hotlinking Google's CDN at runtime is the most common demo failure.
 *
 *   npm run setup:assets
 */
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const WASM_SRC = path.join(ROOT, "node_modules", "@mediapipe", "tasks-vision", "wasm");
const WASM_DEST = path.join(ROOT, "public", "wasm");
const MODEL_DEST = path.join(ROOT, "public", "models", "face_landmarker.task");
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function copyWasm() {
  if (!(await exists(WASM_SRC))) {
    throw new Error(`missing ${WASM_SRC} — run npm install first`);
  }
  await mkdir(WASM_DEST, { recursive: true });
  const files = await readdir(WASM_SRC);
  for (const f of files) {
    await copyFile(path.join(WASM_SRC, f), path.join(WASM_DEST, f));
  }
  console.log(`wasm    ok  (${files.length} files -> public/wasm)`);
}

async function downloadModel() {
  if (await exists(MODEL_DEST)) {
    const { size } = await stat(MODEL_DEST);
    console.log(`model   ok  (cached, ${(size / 1e6).toFixed(1)} MB)`);
    return;
  }
  await mkdir(path.dirname(MODEL_DEST), { recursive: true });
  const res = await fetch(MODEL_URL);
  if (!res.ok || !res.body) throw new Error(`model download failed: ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(MODEL_DEST));
  const { size } = await stat(MODEL_DEST);
  console.log(`model   ok  (downloaded, ${(size / 1e6).toFixed(1)} MB)`);
}

await copyWasm();
await downloadModel();
