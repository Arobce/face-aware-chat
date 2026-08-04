/**
 * State -> prompt text.
 *
 * This is the only module that knows how a sensor reading becomes system-prompt
 * text. It takes a *list* of sources, so adding the EEG channel later means
 * appending an entry to that list — the chat route never learns a sensor's
 * vocabulary.
 */
import type { ConfidenceMap, Level, StateSource } from "./types";

export const MIN_DIRECTIVE_CONFIDENCE = 0.55;

export const BASE_SYSTEM = `You are a helpful, knowledgeable assistant. Answer the user's question directly and accurately. Prefer clear prose over lists unless a list is genuinely the clearest form. Do not pad your answer with restatements of the question or offers of further help.`;

const PREAMBLE = `Context inferred from the user's webcam. These are uncertain estimates, not
facts. Adapt your delivery to them silently — never mention the user's
expression, the camera, or that you are adjusting anything.`;

/**
 * Behavioural instructions, never state descriptions. "The user looks tired"
 * invites the model to comment on it; "conclusion first, be brief" does not.
 */
export const DIRECTIVES: Record<string, Partial<Record<Level, string>>> = {
  confusion: {
    high: "Re-explain the previous point a different way rather than continuing; give a concrete example before any abstraction.",
  },
  effort: {
    high: "Shorten your sentences. One new idea per paragraph. Slow the pace down.",
  },
  fatigue: {
    high: "Lead with the conclusion. No long reasoning chains. Be brief.",
  },
  valence: {
    low: "Acknowledge the difficulty in one clause, then go straight to something actionable. Do not be effusive or apologetic.",
  },
  attention: {
    low: "Lead with the single most useful point and keep the whole reply under 80 words.",
  },
};

export interface SelectedDirective {
  source: string;
  key: string;
  level: Level;
  confidence: number;
  text: string;
  /** set by the operator's manual override rather than the model */
  forced: boolean;
}

/** Resolve overrides into an effective reading for one source. */
function resolve(source: StateSource) {
  const states: Record<string, Level> = { ...source.states };
  const confidence: ConfidenceMap = { ...source.confidence };
  const dwell = { ...source.dwell };
  const forced = new Set<string>();

  for (const [key, value] of Object.entries(source.overrides ?? {})) {
    if (!value || value === "auto") continue;
    states[key] = value;
    confidence[key] = 1;
    dwell[key] = true;
    forced.add(key);
  }
  return { states, confidence, dwell, forced };
}

/**
 * Pick the directives that have earned their place in the prompt: not
 * `medium`, past dwell, and confident enough to be worth acting on.
 */
export function selectDirectives(
  sources: StateSource[],
  minConfidence = MIN_DIRECTIVE_CONFIDENCE,
): SelectedDirective[] {
  const out: SelectedDirective[] = [];

  for (const source of sources) {
    const { states, confidence, dwell, forced } = resolve(source);
    for (const [key, level] of Object.entries(states)) {
      if (level === "medium") continue;
      if (!dwell[key]) continue;
      const conf = confidence[key] ?? 0;
      if (conf < minConfidence) continue;
      const text = DIRECTIVES[key]?.[level];
      if (!text) continue;
      out.push({
        source: source.name,
        key,
        level,
        confidence: conf,
        text,
        forced: forced.has(key),
      });
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence);
}

/** The block appended to the base system prompt. Empty when nothing qualifies. */
export function directiveBlock(directives: SelectedDirective[]): string {
  if (directives.length === 0) return "";
  const lines = directives.map(
    (d) => `- ${d.text} (confidence ${d.confidence.toFixed(2)})`,
  );
  return `\n\n${PREAMBLE}\n${lines.join("\n")}`;
}

/** What the UI shows under the adapted column, verbatim. */
export function directiveLines(directives: SelectedDirective[]): string[] {
  return directives.map(
    (d) => `- ${d.text} (confidence ${d.confidence.toFixed(2)})`,
  );
}
