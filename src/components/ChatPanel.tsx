"use client";

/**
 * The A/B. Same question, two concurrent calls, adjacent columns.
 *
 * The right-hand column also shows the exact directive lines that were
 * injected — without that, the difference between the columns is just a claim.
 */
import { useEffect, useRef, useState } from "react";

import type { StateSource } from "@/lib/face/types";

interface Turn {
  id: number;
  query: string;
  baseline: string;
  adapted: string;
  directives: string[];
  error: string | null;
  pending: boolean;
}

interface Props {
  /** built fresh at send time from the current reading */
  buildSources: () => StateSource[];
  faceUnavailable: string | null;
}

export default function ChatPanel({ buildSources, faceUnavailable }: Props) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nextId = useRef(1);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [turns]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const query = input.trim();
    if (!query || busy) return;

    const id = nextId.current++;
    setInput("");
    setBusy(true);
    setTurns((t) => [
      ...t,
      {
        id,
        query,
        baseline: "",
        adapted: "",
        directives: [],
        error: null,
        pending: true,
      },
    ]);

    // Histories are kept per column so each side stays internally consistent
    // across turns; mixing them would contaminate the comparison.
    const history = {
      baseline: turns
        .filter((t) => !t.error)
        .flatMap((t) => [
          { role: "user" as const, content: t.query },
          { role: "assistant" as const, content: t.baseline },
        ]),
      adapted: turns
        .filter((t) => !t.error)
        .flatMap((t) => [
          { role: "user" as const, content: t.query },
          { role: "assistant" as const, content: t.adapted },
        ]),
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Labels only. No blendshapes, no landmarks, no frames.
        body: JSON.stringify({ query, history, sources: buildSources() }),
      });
      const data = await res.json();
      setTurns((ts) =>
        ts.map((t) =>
          t.id === id
            ? {
                ...t,
                pending: false,
                error: res.ok ? null : (data.error ?? `Request failed (${res.status}).`),
                baseline: data.baseline ?? "",
                adapted: data.adapted ?? "",
                directives: data.directives ?? [],
              }
            : t,
        ),
      );
    } catch {
      setTurns((ts) =>
        ts.map((t) =>
          t.id === id
            ? { ...t, pending: false, error: "Network error reaching /api/chat." }
            : t,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Chat"
      className="border-rule flex h-full min-h-0 flex-col border"
    >
      <header className="border-rule grid grid-cols-2 border-b">
        <h2 className="num text-dim border-rule border-r px-3 py-2 text-[11px] tracking-[0.14em] uppercase">
          without face context
        </h2>
        <h2 className="num text-dim px-3 py-2 text-[11px] tracking-[0.14em] uppercase">
          with face context
        </h2>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {turns.length === 0 && (
          <div className="text-faint px-4 py-10 text-center text-[12px]">
            <p className="mx-auto max-w-[46ch] leading-relaxed">
              Ask something with room to vary in its delivery — a concept
              explanation, a debugging question. Both columns get the identical
              question; only the right one gets the state directives.
            </p>
            {faceUnavailable && (
              <p className="num text-alarm mt-3 text-[11px]">
                face channel unavailable — {faceUnavailable}; both columns will
                match
              </p>
            )}
          </div>
        )}

        {turns.map((turn) => (
          <article key={turn.id} className="border-rule border-b last:border-b-0">
            <div className="border-rule bg-panel-2 border-b px-3 py-2">
              <p className="text-fg text-[13px] whitespace-pre-wrap">
                {turn.query}
              </p>
            </div>

            {turn.error ? (
              <p className="num text-alarm px-3 py-3 text-[11px]">{turn.error}</p>
            ) : (
              <div className="grid grid-cols-2">
                <Column
                  body={turn.baseline}
                  pending={turn.pending}
                  className="border-rule border-r"
                />
                <Column body={turn.adapted} pending={turn.pending}>
                  <div className="border-rule mt-3 border-t pt-2">
                    <div className="num text-faint mb-1 text-[10px] tracking-[0.12em] uppercase">
                      injected directives
                    </div>
                    {turn.pending ? (
                      <p className="num text-faint text-[10px]">…</p>
                    ) : turn.directives.length === 0 ? (
                      <p className="num text-faint text-[10px]">
                        none — no state passed confidence and dwell gating
                      </p>
                    ) : (
                      <ul className="num text-dim space-y-1 text-[10px] leading-[1.5]">
                        {turn.directives.map((d) => (
                          <li key={d}>{d}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </Column>
              </div>
            )}
          </article>
        ))}
      </div>

      <form onSubmit={send} className="border-rule border-t p-2">
        <div className="flex gap-2">
          <label htmlFor="chat-input" className="sr-only">
            Message
          </label>
          <input
            id="chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="ask something"
            autoComplete="off"
            className="border-rule-bright bg-panel-2 text-fg placeholder:text-faint flex-1 border px-3 py-2 text-[13px]"
          />
          <button
            type="submit"
            disabled={busy || input.trim().length === 0}
            className="num border-rule-bright text-fg hover:border-attention border px-4 py-2 text-[11px] tracking-wide uppercase disabled:opacity-40 disabled:hover:border-[var(--color-rule-bright)]"
          >
            {busy ? "…" : "send"}
          </button>
        </div>
      </form>
    </section>
  );
}

function Column({
  body,
  pending,
  className = "",
  children,
}: {
  body: string;
  pending: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={`px-3 py-3 ${className}`}>
      {pending ? (
        <p className="num text-faint text-[11px]">waiting on claude…</p>
      ) : (
        <p className="text-fg text-[12.5px] leading-relaxed whitespace-pre-wrap">
          {body}
        </p>
      )}
      {children}
    </div>
  );
}
