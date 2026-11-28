import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  deleteDocument,
  getHealth,
  listDocuments,
  streamChat,
  uploadDocument,
  type ChatTurn,
  type DocumentRecord,
  type Health,
  type Source,
} from "./api";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: Source[];
  citations?: number[];
  error?: string;
  pending?: boolean;
}

const SUGGESTIONS = ["Summarise this document", "What are the key points?", "List any dates or deadlines"];

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const refreshDocs = useCallback(() => listDocuments().then(setDocs).catch((e) => setNotice(e.message)), []);

  useEffect(() => {
    getHealth().then(setHealth).catch(() => setNotice("Can't reach the API. Is it running on port 3001?"));
    refreshDocs();
  }, [refreshDocs]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    setNotice(null);
    for (const file of Array.from(files)) {
      setUploading(file.name);
      try {
        await uploadDocument(file);
      } catch (e) {
        setNotice(`${file.name}: ${(e as Error).message}`);
      }
    }
    setUploading(null);
    refreshDocs();
  }

  async function handleDelete(doc: DocumentRecord) {
    if (!confirm(`Remove "${doc.filename}" from the knowledge base?`)) return;
    await deleteDocument(doc.id).catch((e) => setNotice(e.message));
    refreshDocs();
  }

  function patchLast(patch: (m: Message) => Message) {
    setMessages((prev) => prev.map((m, i) => (i === prev.length - 1 ? patch(m) : m)));
  }

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const history: ChatTurn[] = messages
      .filter((m) => !m.error && m.content)
      .map((m) => ({ role: m.role, content: m.content }));

    setInput("");
    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: "user", content: q },
      { id: crypto.randomUUID(), role: "assistant", content: "", pending: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamChat(
        q,
        history,
        {
          onSources: (sources) => patchLast((m) => ({ ...m, sources })),
          onToken: (text) => patchLast((m) => ({ ...m, content: m.content + text })),
          onDone: ({ citations }) => patchLast((m) => ({ ...m, citations, pending: false })),
          onError: (error) => patchLast((m) => ({ ...m, error, pending: false })),
        },
        controller.signal,
      );
    } catch (e) {
      if ((e as Error).name !== "AbortError") patchLast((m) => ({ ...m, error: (e as Error).message }));
    } finally {
      patchLast((m) => ({ ...m, pending: false }));
      setBusy(false);
      abortRef.current = null;
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    ask(input);
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden>◆</span>
          <div>
            <h1>DocChat</h1>
            <p>RAG on AWS Bedrock</p>
          </div>
        </div>

        <label
          className={`dropzone ${uploading ? "busy" : ""}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFiles(e.dataTransfer.files);
          }}
        >
          <input type="file" accept=".pdf,.txt,.md" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
          {uploading ? (
            <span>Indexing {uploading}…</span>
          ) : (
            <>
              <strong>Upload documents</strong>
              <span>PDF, TXT or MD. Drop files or click</span>
            </>
          )}
        </label>

        <h2>Knowledge base ({docs.length})</h2>
        <ul className="doclist">
          {docs.length === 0 && <li className="empty">No documents yet.</li>}
          {docs.map((d) => (
            <li key={d.id}>
              <div>
                <span className="docname" title={d.filename}>{d.filename}</span>
                <span className="meta">
                  {d.pages} {d.pages === 1 ? "page" : "pages"} · {d.chunks} chunks · {formatBytes(d.sizeBytes)}
                </span>
              </div>
              <button className="icon" onClick={() => handleDelete(d)} aria-label={`Delete ${d.filename}`}>
                ✕
              </button>
            </li>
          ))}
        </ul>

        {health && (
          <footer className="status">
            <span className={`dot ${health.provider === "bedrock" ? "live" : "mock"}`} />
            {health.provider === "bedrock" ? health.chatModel : "Mock mode (offline)"} · {health.vectorStore}
          </footer>
        )}
      </aside>

      <main className="chat">
        {notice && (
          <div className="notice" role="alert">
            {notice}
            <button className="icon" onClick={() => setNotice(null)} aria-label="Dismiss">✕</button>
          </div>
        )}

        <div className="messages">
          {messages.length === 0 ? (
            <div className="welcome">
              <h2>Ask questions about your documents</h2>
              <p>Answers are grounded in your uploads, with citations to the exact page.</p>
              <div className="suggestions">
                {SUGGESTIONS.map((s) => (
                  <button key={s} onClick={() => ask(s)} disabled={docs.length === 0}>
                    {s}
                  </button>
                ))}
              </div>
              {docs.length === 0 && <p className="hint">Upload a document to get started.</p>}
            </div>
          ) : (
            messages.map((m) => <MessageView key={m.id} message={m} />)
          )}
          <div ref={endRef} />
        </div>

        <form className="composer" onSubmit={onSubmit}>
          <textarea
            value={input}
            placeholder={docs.length ? "Ask a question…" : "Upload a document first"}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                ask(input);
              }
            }}
          />
          {busy ? (
            <button type="button" onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button type="submit" disabled={!input.trim()}>Send</button>
          )}
        </form>
      </main>
    </div>
  );
}

function MessageView({ message }: { message: Message }) {
  const [active, setActive] = useState<number | null>(null);
  if (message.role === "user") return <div className="msg user">{message.content}</div>;

  const cited = new Set(message.citations ?? []);
  const sources = message.sources ?? [];
  const shown = cited.size ? sources.filter((s) => cited.has(s.id)) : sources;

  return (
    <div className="msg assistant">
      {message.content ? (
        <div className="answer">{renderWithCitations(message.content, setActive)}</div>
      ) : message.pending ? (
        <div className="typing" aria-label="Thinking"><span /><span /><span /></div>
      ) : null}
      {message.error && <div className="error">{message.error}</div>}
      {shown.length > 0 && !message.pending && (
        <details className="sources" open={active !== null}>
          <summary>{shown.length} {shown.length === 1 ? "source" : "sources"}</summary>
          {shown.map((s) => (
            <div key={s.id} className={`source ${active === s.id ? "active" : ""}`} onMouseEnter={() => setActive(s.id)}>
              <div className="source-head">
                <span className="badge">{s.id}</span>
                <span>{s.filename}</span>
                <span className="meta">p.{s.page} · {(s.score * 100).toFixed(0)}% match</span>
              </div>
              <p>{s.text}</p>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

/** Turns "[1]" / "[1, 2]" in the answer into small citation chips. */
function renderWithCitations(text: string, onCite: (id: number) => void): ReactNode[] {
  return text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).map((part, i) => {
    const m = /^\[(.+)\]$/.exec(part);
    if (!m) return <span key={i}>{part}</span>;
    return (
      <span key={i} className="cites">
        {m[1]!.split(",").map((n) => {
          const id = Number(n.trim());
          return (
            <button key={id} className="cite" onClick={() => onCite(id)} title={`Show source ${id}`}>
              {id}
            </button>
          );
        })}
      </span>
    );
  });
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
