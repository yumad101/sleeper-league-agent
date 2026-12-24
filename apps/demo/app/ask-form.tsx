"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import type { PublicEvent } from "../lib/events";

type Row = { id: number; name: string; args: string; state: "running" | "ok" | "failed"; ms?: number };
type Status = "idle" | "running" | "done" | "error";

const FALLBACK = "The demo is resting, try again later.";

export function AskForm({ examples }: { examples: readonly { label: string; question: string }[] }) {
  const [question, setQuestion] = useState("");
  const [league, setLeague] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [rows, setRows] = useState<Row[]>([]);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);

  async function ask(q: string) {
    current.current?.abort();
    const ctl = new AbortController();
    current.current = ctl;
    setStatus("running");
    setRows([]);
    setAnswer("");
    setError("");
    let nextId = 0;
    const onEvent = (e: PublicEvent) => {
      if (e.type === "tool_call") setRows((r) => [...r, { id: nextId++, name: e.name, args: e.args, state: "running" }]);
      else if (e.type === "tool_result")
        setRows((r) => {
          const i = r.findIndex((x) => x.name === e.name && x.state === "running");
          if (i < 0) return r;
          const copy = [...r];
          copy[i] = { ...copy[i]!, state: e.ok ? "ok" : "failed", ms: e.ms };
          return copy;
        });
      else if (e.type === "final") {
        setAnswer(e.answer);
        setStatus("done");
      } else if (e.type === "error") {
        setError(e.message);
        setStatus("error");
      }
    };
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(league.trim() ? { question: q, league: league.trim() } : { question: q }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        setError(typeof body?.error === "string" ? body.error : FALLBACK);
        setStatus("error");
        return;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      let ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += value;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const e = JSON.parse(line) as PublicEvent;
          if (e.type === "final" || e.type === "error") ended = true;
          onEvent(e);
        }
      }
      if (!ended) {
        setError(FALLBACK);
        setStatus("error");
      }
    } catch {
      if (ctl.signal.aborted) return;
      setError(FALLBACK);
      setStatus("error");
    }
  }

  function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    const q = question.trim();
    if (q.length < 3) {
      setError("Type a question of at least 3 characters.");
      setStatus("error");
      return;
    }
    void ask(q);
  }

  const busy = status === "running";
  return (
    <>
      <form className="ask" onSubmit={onSubmit} aria-describedby="league-note">
        <label htmlFor="question">Your question</label>
        <textarea
          id="question"
          name="question"
          rows={3}
          maxLength={500}
          required
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Who should I start at C this week?"
        />
        <div className="row">
          <div className="league">
            <label htmlFor="league">League ID or Sleeper username (optional)</label>
            <input
              id="league"
              name="league"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={40}
              pattern="[A-Za-z0-9_]*"
              value={league}
              onChange={(e) => setLeague(e.target.value)}
              placeholder="Sample league"
            />
          </div>
          <button type="submit" disabled={busy}>
            {busy ? "Asking…" : "Ask"}
          </button>
        </div>
        <p id="league-note" className="note">
          Default league is an anonymized snapshot. Paste your own public Sleeper league ID to try it live.
        </p>
        <div className="chips" role="group" aria-label="Example questions">
          {examples.map((x) => (
            <button
              key={x.label}
              type="button"
              className="chip"
              disabled={busy}
              title={x.question}
              onClick={() => {
                setQuestion(x.question);
                void ask(x.question);
              }}
            >
              {x.label}
            </button>
          ))}
        </div>
      </form>

      <section className="results" aria-live="polite" aria-busy={busy}>
        {rows.length > 0 && (
          <>
            <h2>Tool calls</h2>
            <ol className="log" data-testid="tool-log">
              {rows.map((r) => (
                <li key={r.id} className={`call ${r.state}`} data-testid="tool-row">
                  <span className="name">{r.name}</span>
                  <span className="args">{r.args}</span>
                  <span className="state">{r.state === "running" ? "running" : r.state === "ok" ? `ok, ${r.ms} ms` : `failed, ${r.ms} ms`}</span>
                </li>
              ))}
            </ol>
          </>
        )}
        {busy && rows.length === 0 && <p className="wait">Thinking…</p>}
        {answer && (
          <div className="answer" data-testid="answer">
            <h2>Answer</h2>
            <Answer text={answer} />
          </div>
        )}
        {error && (
          <p className="error" role="alert" data-testid="error">
            {error}
          </p>
        )}
      </section>
    </>
  );
}

/** Inline **bold** only. Everything else stays text: React escapes it, and no HTML is ever injected. */
function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}

/** Minimal Markdown: paragraphs, "-"/"*"/"1." lists and "#" headings, as React elements. The answer is untrusted text. */
function Answer({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(" "))}</p>);
    para = [];
  };
  const flushList = () => {
    if (list) {
      const items = list.items.map((it, i) => <li key={i}>{inline(it)}</li>);
      blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    }
    list = null;
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const num = /^\d+[.)]\s+(.*)$/.exec(line);
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (!line) {
      flushPara();
      flushList();
    } else if (bullet || num) {
      flushPara();
      const ordered = !!num;
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? num)![1]!);
    } else if (head) {
      flushPara();
      flushList();
      blocks.push(<h3 key={blocks.length}>{inline(head[1]!)}</h3>);
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return <>{blocks}</>;
}
