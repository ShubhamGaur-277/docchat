# DocChat: chat with your documents on AWS Bedrock

![docchat overview](docs/cover.png)

> **Live demo:** https://docchat-demo-3gsn.onrender.com (free hosting: the first visit after a quiet spell can take about a minute to wake up). Runs in offline demo mode, so no AI keys or costs are involved.

Upload PDFs, Markdown or text files and ask questions in plain English. Answers stream in word by word, are grounded **only** in your documents, and cite the exact file and page they came from.

**Stack:** Node.js 22 · TypeScript · Fastify · AWS Bedrock (Amazon Nova or Claude + Titan Text Embeddings V2) · PostgreSQL + pgvector · React 19 · Vite

> Status: works end to end locally (mock mode or real Bedrock). AWS deployment (Lambda/ECS + IaC) is the next milestone.

## Features

- **Retrieval-augmented generation (RAG):** documents are split into overlapping chunks, embedded with Titan V2 and searched by cosine similarity.
- **Citations you can check:** every answer cites sources as `[1]`, `[2]`; the UI shows the matching passage, file, page and match score.
- **Streaming answers** over Server-Sent Events, with a Stop button that also cancels the Bedrock call (no paying for tokens nobody reads).
- **Prompt-injection hygiene:** document text is escaped and treated as data, never as instructions.
- **Follow-up questions:** recent chat history is sent so "what about sick leave?" works.
- **Pluggable backends:**
  - AI: `bedrock` (real) or `mock` (fully offline, for UI work and CI)
  - Vector store: `pgvector` (Postgres, HNSW index) or `memory` (JSON file, zero setup)
- **Friendly errors:** Bedrock throttling, missing model access or missing credentials are turned into messages that say what to fix.
- **Cost guardrails:** a daily token cap in the app, plus least-privilege IAM and AWS budget/spend-limit kill switches (see below).
- **Tested:** 32 tests covering chunking, retrieval, prompt building, the HTTP API and streaming over a real socket.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React UI]
  end
  subgraph API[Node.js API · Fastify]
    ING[Ingest: parse → chunk → embed]
    RAG[Answer: embed question → search → prompt → stream]
  end
  UI -- upload --> ING
  UI -- question / SSE stream --> RAG
  ING -- Titan Embeddings V2 --> BR[(AWS Bedrock)]
  RAG -- Titan + Claude ConverseStream --> BR
  ING -- chunks + vectors --> DB[(Postgres + pgvector)]
  RAG -- top-k cosine search --> DB
```

**Ingest:** PDF pages are extracted with `unpdf`, split into ~1,000-character chunks with 150 characters of overlap (preferring paragraph, then sentence, then word boundaries, and never crossing pages), embedded, and stored with their page number.

**Answer:** the question is embedded, the top 5 chunks are retrieved, weak matches are dropped, and Claude is prompted to answer only from those sources and cite them. Sources are sent to the browser first, then the answer tokens stream in.

## Quick start (no AWS needed)

```bash
npm install
cp .env.example apps/api/.env      # defaults to AI_PROVIDER=mock, VECTOR_STORE=memory
npm run dev                         # API on :3001, web on :5173
```

Open http://localhost:5173, upload a document and ask a question. Mock mode quotes the most relevant sentences instead of calling an LLM.

## Using real AWS Bedrock

1. In the AWS console, open **Bedrock → Model access** in your region and enable **Titan Text Embeddings V2** and a chat model. The default is **Amazon Nova Lite** (first-party, covered by AWS Free Tier credits); Claude works too by changing the model ID, but third-party models may be billed through AWS Marketplace.
2. Give your local AWS profile these IAM permissions: `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream`.
3. Copy the chat model's **inference profile ID** from **Bedrock → Model catalog** and set it in `apps/api/.env`:

```bash
AI_PROVIDER=bedrock
AWS_REGION=us-east-1
AWS_PROFILE=your-profile
BEDROCK_CHAT_MODEL_ID=us.amazon.nova-lite-v1:0   # or a Claude inference profile ID from your console
```

Credentials come from the standard AWS chain (`AWS_PROFILE`, SSO, or an IAM role when deployed). No keys are stored in this repo.

## Using Postgres + pgvector

With Docker:

```bash
docker compose up -d
```

Or with Homebrew on macOS:

```bash
brew install postgresql@17 pgvector && brew services start postgresql@17
createdb rag
```

Then set `VECTOR_STORE=pgvector` and `DATABASE_URL` in `apps/api/.env`. Tables and the HNSW index are created on startup.

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Provider, model and vector store in use |
| `GET` | `/api/documents` | List indexed documents |
| `POST` | `/api/documents` | Upload a file (`multipart/form-data`, field `file`) |
| `DELETE` | `/api/documents/:id` | Remove a document and its chunks |
| `POST` | `/api/chat` | `{ question, history? }` → SSE stream: `sources`, `token`…, `done` (or `error`) |

## Project layout

```
apps/
  api/            Fastify API
    src/ai/       Bedrock + mock providers (embeddings, streaming chat)
    src/ingest/   PDF/text parsing and chunking
    src/store/    pgvector and in-memory vector stores
    src/rag/      prompt building and the RAG service
    test/         Vitest tests
  web/            React + Vite UI
```

## Scripts

```bash
npm run dev         # API + web with hot reload
npm test            # API tests
npm run typecheck   # both apps
npm run build       # production builds
```

## Cost notes

Costs scale with tokens. Per question: one small embedding call, plus a Claude call whose input is about 5 chunks (roughly 1,500–2,000 tokens) plus the answer. Ingesting a document costs one embedding call per chunk. Check current prices on the [Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/). A small model like Claude Haiku keeps a demo well within free-tier credits.

## Cost guardrails

Running AI apps on a personal AWS account should never produce a surprise bill. DocChat uses four layers of protection:

| Layer | Where | What it does |
|---|---|---|
| **Daily token cap** | App (`DAILY_TOKEN_LIMIT`) | Counts embedding and chat tokens per UTC day and refuses new uploads/questions once the cap is hit. Instant, unlike billing data. |
| **Least-privilege IAM** | AWS IAM | The app's IAM user can only invoke Amazon Nova Lite/Micro and Titan Embeddings V2. Marketplace subscriptions, provisioned throughput, fine-tuning and batch jobs are explicitly denied. |
| **Budget kill switch** | AWS Budgets action | When monthly usage (excluding credits) passes the budget, AWS automatically attaches a deny-all-Bedrock policy to the app's IAM user. |
| **Account spend limit** | AWS spend limits | Hard monthly cap: the AWS project pauses instead of billing further. |

The current day's usage is visible at `GET /api/health`.

## Roadmap

- [x] Ingest, chunk, embed, retrieve, stream with citations
- [x] React UI with sources and stop button
- [x] Mock mode and tests
- [ ] Deploy to AWS (Lambda or ECS Fargate) with infrastructure as code
- [ ] Authentication and per-user document spaces
- [ ] Hybrid search (keyword + vector) and re-ranking
