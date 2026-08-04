import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";

import {
  BASE_SYSTEM,
  directiveBlock,
  directiveLines,
  selectDirectives,
} from "@/lib/face/directives";
import type { StateSource } from "@/lib/face/types";

export const runtime = "nodejs";
export const maxDuration = 30;

// Haiku on purpose: latency reads as brokenness in a live demo, and every turn
// costs two calls.
const MODEL = "claude-haiku-4-5-20251001";
const MAX_TOKENS = 1000;

interface Msg {
  role: "user" | "assistant";
  content: string;
}

interface Body {
  query?: string;
  /** separate histories so each column stays internally consistent */
  history?: { baseline?: Msg[]; adapted?: Msg[] };
  /** generic list of sensor channels — the route never inspects their keys */
  sources?: StateSource[];
}

function messages(history: Msg[] | undefined, query: string) {
  const prior = (history ?? [])
    .filter((m) => typeof m.content === "string" && m.content.trim().length > 0)
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content }));
  return [...prior, { role: "user" as const, content: query }];
}

function textOf(response: Anthropic.Message): string {
  return response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

export async function POST(req: Request) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    // Surfaced in the chat panel as a readable message rather than a 500 the
    // user only finds in the console.
    return NextResponse.json(
      {
        error:
          "ANTHROPIC_API_KEY is not set. Add it to .env.local and restart the dev server.",
      },
      { status: 400 },
    );
  }

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Malformed request body." }, { status: 400 });
  }

  const query = body.query?.trim();
  if (!query) {
    return NextResponse.json({ error: "Empty message." }, { status: 400 });
  }

  const selected = selectDirectives(body.sources ?? []);
  const adaptedSystem = BASE_SYSTEM + directiveBlock(selected);

  const client = new Anthropic({ apiKey });

  try {
    const [baseline, adapted] = await Promise.all([
      client.messages.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: BASE_SYSTEM,
        messages: messages(body.history?.baseline, query),
      }),
      client.messages.create({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: adaptedSystem,
        messages: messages(body.history?.adapted, query),
      }),
    ]);

    return NextResponse.json({
      baseline: textOf(baseline),
      adapted: textOf(adapted),
      // Showing the exact injected text is what convinces a viewer the effect
      // is real rather than temperature noise.
      directives: directiveLines(selected),
      applied: selected.map((d) => ({
        source: d.source,
        key: d.key,
        level: d.level,
        confidence: d.confidence,
        forced: d.forced,
      })),
    });
  } catch (e) {
    const status =
      e instanceof Anthropic.APIError && typeof e.status === "number" ? e.status : 502;
    const message =
      e instanceof Anthropic.APIError
        ? `Claude API error ${e.status}: ${e.message}`
        : "Could not reach the Claude API.";
    return NextResponse.json({ error: message }, { status });
  }
}
