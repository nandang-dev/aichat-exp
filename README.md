# RAG Assistant: multi-tenant document Q&A with an embeddable chat widget

A self-hosted retrieval-augmented generation (RAG) service. Each tenant (`appId`) gets its own document folder and vector index. Users then ask questions through a chat page, a REST/SSE API, or a widget that any website can embed with one `<script>` tag. Answers are grounded in the retrieved document chunks, and every answer returns its sources with similarity scores.

It runs entirely on local models through [Ollama](https://ollama.com), so documents never leave the server and there is no per-token cost.

## Architecture

```
                 ┌──────────────── indexing (POST /rag/reindex) ────────────────┐
docs/<appId>/ ──▶ extract text ──▶ chunk 800 chars ──▶ embed each chunk ──▶ data/<appId>_index.json
 .txt .pdf        (pdf-parse,       150 overlap        (EMBED_MODEL)
 .doc .docx        mammoth,
                   textract)

                 ┌──────────────── answering (POST /rag/chat, GET /rag/chat/stream) ─┐
question ──▶ embed question ──▶ cosine similarity vs. tenant index ──▶ top-K chunks
                                                                          │
         answer + sources ◀── CHAT_MODEL with a grounding system prompt ◀─┘
         (JSON, or SSE: sources first, then tokens)
```

| Layer | Implementation |
|---|---|
| API | NestJS 11 (TypeScript) |
| Embeddings | `embeddinggemma` via Ollama `/api/embed` |
| Generation | `qwen2.5:7b` via Ollama `/api/chat` (blocking or streamed) |
| Vector store | One JSON file per tenant, brute-force cosine similarity |
| Parsing | `pdf-parse` (PDF), `mammoth` (DOCX), `textract` (DOC) |
| Front end | Static HTML: chat page, document manager, widget builder, `widget.js` |

## Design decisions and trade-offs

- **Local models instead of a hosted API.** This keeps private documents on-premise and makes inference free. The cost is answer quality and latency, which depend on the local hardware. Models are set through env vars, so a different Ollama model can be swapped in without code changes.
- **Grounding prompt + visible sources.** The system prompt restricts answers to the retrieved context and tells the model to say so when the answer is missing. Each source is returned with its file, chunk index and score, so a wrong answer can be traced back to retrieval or to generation.
- **JSON file index instead of a vector database.** There is nothing to operate, and the index is easy to inspect. Search is a linear scan, which is fine for a few thousand chunks per tenant but will not scale to large corpora. pgvector is the planned replacement.
- **Fixed-size character chunks (800 / 150 overlap).** Simple and predictable. Splitting on headings or sentences would preserve meaning better and is a known improvement.
- **Streaming over SSE.** The client receives the sources event first and then the tokens, so the UI can show citations before the answer finishes.

## Running locally

Requirements: Node.js 20.12+ and Ollama. `qwen2.5:7b` needs about 5 GB of RAM.

```bash
# 1. Models
ollama serve
ollama pull embeddinggemma
ollama pull qwen2.5:7b

# 2. Dependencies (the DOC/DOCX parsers are declared in the root package.json)
npm install
cd backend && npm install

# 3. Config (optional; defaults work with a local Ollama)
cp .env.example .env

# 4. Run
npm run start:dev
```

Then build the index for the bundled demo tenant and ask a question:

```bash
curl -X POST localhost:3000/rag/reindex -H 'Content-Type: application/json' -d '{"appId":"demo"}'
curl -X POST localhost:3000/rag/chat    -H 'Content-Type: application/json' \
     -d '{"appId":"demo","question":"Can I return opened coffee beans?"}'
```

The `demo` tenant (`backend/docs/demo/`) holds three short documents for a fictional coffee shop.

| Page | URL |
|---|---|
| Chat | http://localhost:3000/ |
| Document manager (upload, replace, delete, reindex) | http://localhost:3000/documents.html |
| Widget builder (generates the embed snippet) | http://localhost:3000/widget-builder.html |

## Configuration

All settings are optional. See `backend/.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Ollama server |
| `EMBED_MODEL` | `embeddinggemma` | Embedding model |
| `CHAT_MODEL` | `qwen2.5:7b` | Answer model |
| `RAG_TOP_K` | `3` | Chunks retrieved per question |
| `DOCS_DIR` | `docs` | Root of per-tenant document folders |
| `DATA_DIR` | `data` | Where per-tenant indexes are written |

## API

| Method | Path | Body / query | Description |
|---|---|---|---|
| GET | `/rag/apps` | – | List tenants (folders in `DOCS_DIR`) |
| GET | `/rag/documents` | `?appId=` | List a tenant's documents |
| POST | `/rag/upload` | multipart `file`, `appId` | Upload a document |
| PUT | `/rag/documents/:filename/replace` | multipart `file`, `appId` | Replace a document |
| DELETE | `/rag/documents/:filename` | `?appId=` | Delete a document |
| POST | `/rag/reindex` | `{ appId }` | Rebuild the tenant's index |
| POST | `/rag/chat` | `{ appId, question }` | Answer and sources as JSON |
| GET | `/rag/chat/stream` | `?appId=&question=` | SSE events: `sources`, `token`, `done` |

## Embedding the widget

```html
<script>
  window.AiChatWidgetConfig = { apiBaseUrl: 'https://your-server', appId: 'demo', stream: true };
</script>
<script src="https://your-server/widget.js"></script>
```

## Known limitations and next steps

- No authentication: any caller can read or change any tenant. This has to be added before a public deployment.
- No automated accuracy evaluation yet. Planned: a question set with expected sources, plus retrieval hit-rate and groundedness scores.
- No latency or token metrics per request.
- Planned: pluggable providers (Ollama, Anthropic, OpenAI) and pgvector as the vector store.
