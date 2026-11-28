export interface DocumentRecord {
  id: string;
  filename: string;
  pages: number;
  chunks: number;
  sizeBytes: number;
  createdAt: string;
}

export interface Source {
  id: number;
  filename: string;
  page: number;
  text: string;
  score: number;
}

export interface Health {
  ok: boolean;
  provider: string;
  chatModel: string;
  vectorStore: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const BASE = import.meta.env.VITE_API_URL ?? "";

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return body.error ?? `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export async function getHealth(): Promise<Health> {
  const res = await fetch(`${BASE}/api/health`);
  if (!res.ok) throw new Error(await errorMessage(res));
  return res.json();
}

export async function listDocuments(): Promise<DocumentRecord[]> {
  const res = await fetch(`${BASE}/api/documents`);
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()).documents;
}

export async function uploadDocument(file: File): Promise<DocumentRecord> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${BASE}/api/documents`, { method: "POST", body: form });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()).document;
}

export async function deleteDocument(id: string): Promise<void> {
  const res = await fetch(`${BASE}/api/documents/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(await errorMessage(res));
}

export interface StreamHandlers {
  onSources(sources: Source[]): void;
  onToken(text: string): void;
  onDone(info: { citations: number[]; model: string }): void;
  onError(message: string): void;
}

/** POSTs the question and parses the server-sent event stream (EventSource only supports GET). */
export async function streamChat(
  question: string,
  history: ChatTurn[],
  handlers: StreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, history }),
    signal,
  });
  if (!res.ok || !res.body) {
    handlers.onError(await errorMessage(res));
    return;
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (!event || data === undefined) continue;
      const payload = JSON.parse(data);
      if (event === "sources") handlers.onSources(payload);
      else if (event === "token") handlers.onToken(payload);
      else if (event === "done") handlers.onDone(payload);
      else if (event === "error") handlers.onError(payload.error);
    }
  }
}
