# RAG Assistant: multi-tenant document Q&A with an embeddable chat widget

A retrieval-augmented generation (RAG) service. Each tenant (`appId`) gets its own document folder and vector index. Users then ask questions through a chat page, a REST/SSE API, or a widget that any website can embed with one `<script>` tag. Answers are grounded in the retrieved document chunks, and every answer returns its sources with similarity scores.

The LLM layer is one adapter over the official `openai` SDK, so it works with any OpenAI-compatible API. It has been tested with the **NVIDIA API Catalog** (Nemotron chat + Nemotron embeddings) and with a local **[Ollama](https://ollama.com)** (fully on-premise, no per-token cost). Switching providers is a `.env` change.

## Architecture

```
                 ┌──────────────── indexing (POST /rag/reindex) ────────────────┐
docs/<appId>/ ──▶ extract text ──▶ chunk 800 chars ──▶ embed as "passage" ──▶ vector store (one transaction)
 .txt .pdf        (pdf-parse,       150 overlap        (EMBED_MODEL)        pgvector: document_chunk
 .doc .docx        mammoth,                                                 json: data/<appId>_index.json
                   textract)

                 ┌──────────────── answering (POST /rag/chat, GET /rag/chat/stream) ─┐
question ──▶ embed as "query" ──▶ cosine search inside the tenant (HNSW) ──▶ top-K chunks
                                                                          │
         answer + sources ◀── CHAT_MODEL with a grounding system prompt ◀─┘
         + metrics (JSON, or SSE: sources, tokens, done with metrics)
```

| Layer | Implementation |
|---|---|
| API | NestJS 11 (TypeScript) |
| LLM access | Official `openai` SDK against any OpenAI-compatible base URL (NVIDIA, OpenAI, Ollama, Groq, vLLM, ...) |
| Generation | Chat Completions, blocking or streamed; e.g. `nvidia/nemotron-3.5-lightning-30b-a3b` or `qwen2.5:7b` |
| Embeddings | Embeddings API in batches, 768 dimensions; e.g. `nvidia/nemotron-3.5-embed-1b` or `embeddinggemma` |
| Vector store | Postgres + pgvector (HNSW, cosine) with plain SQL via `pg`; or one JSON file per tenant (`VECTOR_STORE=json`) |
| Parsing | `pdf-parse` (PDF), `mammoth` (DOCX), `textract` (DOC) |
| Front end | Static HTML: chat page, document manager, widget builder, `widget.js` |

## Design decisions and trade-offs

- **One OpenAI-compatible adapter instead of one integration per vendor.** NVIDIA, OpenAI, Ollama and most hosted open-model APIs speak the same Chat Completions and Embeddings protocol, so `OpenAiCompatibleLlmClient` covers them all, and chat and embeddings can even use different providers. Provider-specific options go through `CHAT_EXTRA_BODY`, `EMBED_DIMENSIONS` and `EMBED_INPUT_TYPE`, not code branches. Hosted vs. local is the usual trade-off: hosted models answer better and faster on small hardware; Ollama keeps documents on-premise and costs nothing per token.
- **Asymmetric embeddings.** NVIDIA's retrieval embedders encode documents and questions differently (`input_type: passage` vs. `query`). The client always says which one it is embedding; symmetric models simply ignore it.
- **Reasoning off for grounded Q&A.** Nemotron is a reasoning model. For short answers from given context, reasoning mostly adds latency and tokens. In a quick check on the same grounded question it took about 4.1 s and 249 reasoning tokens with reasoning on, versus about 0.9 s and 0 reasoning tokens with it off (`CHAT_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}`).
- **Never compare vectors from different models.** Each chunk stores its `embed_model`, and search only compares chunks embedded by the current `EMBED_MODEL`. If a tenant was indexed with another model, the API returns 409 and asks for a reindex instead of returning meaningless matches.
- **Metrics on every answer.** Responses (and the SSE `done` event) carry `retrievalMs`, `generationMs`, input/output tokens, the top similarity score and the models used, and each answer is logged on one line. That is the raw material for tracking cost, latency and retrieval quality per tenant.
- **Grounding prompt + visible sources.** The system prompt restricts answers to the retrieved context and tells the model to say so when the answer is missing. Each source is returned with its file, chunk index and score, so a wrong answer can be traced back to retrieval or to generation.
- **pgvector behind a small `VectorStore` interface.** `RagService` only calls `replaceTenant()` and `search()`. `PgVectorStore` is the default; `JsonVectorStore` (linear scan over a file) needs no database and serves as a reference implementation in tests.
- **Plain SQL instead of an ORM.** There are three queries, and the interesting parts (the `<=>` operator, `vector_cosine_ops`, the HNSW index) are pgvector features that ORMs mostly hide or don't support. The schema is a versioned, idempotent script in `sql/`, not generated migrations.
- **Tenant filter + approximate index.** All tenants share one HNSW index. With a `WHERE app_id = ...` filter, a plain HNSW scan can return fewer than K rows, because it filters after finding the nearest neighbours. On pgvector 0.8+ the search turns on `hnsw.iterative_scan = relaxed_order` and re-sorts the candidates in a materialized CTE. The service detects the extension version at startup.
- **Atomic reindex.** A tenant is reindexed with `DELETE` + one `INSERT ... SELECT unnest(...)` in a single transaction, so a failed reindex keeps the old index. Chunks are embedded in batches (`EMBED_BATCH_SIZE`) instead of one HTTP call per chunk.
- **Fail fast on dimension mismatch.** The `vector(768)` column size is read from the catalog at startup, and every embedding is checked against it, so switching `EMBED_MODEL` to a model with another size produces a clear error instead of a failed insert halfway through.
- **Fixed-size character chunks (800 / 150 overlap).** Simple and predictable. Splitting on headings or sentences would preserve meaning better and is a known improvement.
- **Streaming over SSE.** The client receives the sources event first and then the tokens, so the UI can show citations before the answer finishes.

## Running locally

Requirements: Node.js 20.12+, PostgreSQL with the [pgvector](https://github.com/pgvector/pgvector) extension (0.8+ recommended), and either an API key for an OpenAI-compatible provider (e.g. a free key from [build.nvidia.com](https://build.nvidia.com)) or a local Ollama. To try it without Postgres, set `VECTOR_STORE=json`.

```bash
# 1. Only for local models: ollama pull embeddinggemma && ollama pull qwen2.5:7b

# 2. Dependencies
npm install

# 3. Config: set LLM_BASE_URL, LLM_API_KEY and models for your provider, plus DATABASE_URL
cp .env.example .env

# 4. Schema: creates the database if missing, then extension, table and indexes (idempotent)
npm run db:setup

# 5. Run
npm run start:dev
```

Then build the index for the bundled demo tenant and ask a question:

```bash
curl -X POST localhost:3000/rag/reindex -H 'Content-Type: application/json' -d '{"appId":"demo"}'
curl -X POST localhost:3000/rag/chat    -H 'Content-Type: application/json' \
     -d '{"appId":"demo","question":"Can I return opened coffee beans?"}'
```

The `demo` tenant (`docs/demo/`) holds three short documents for a fictional coffee shop.

| Page | URL |
|---|---|
| Chat | http://localhost:3000/ |
| Document manager (upload, replace, delete, reindex) | http://localhost:3000/documents.html |
| API source manager | http://localhost:3000/api-sources.html |
| Widget builder (generates the embed snippet) | http://localhost:3000/widget-builder.html |

## Deploying with Docker / Coolify

The `Dockerfile` builds a two-stage image (Node 22, runs as the non-root `node` user, health check on `GET /rag/test`). Build and run it anywhere:

```bash
docker build -t rag-assistant .
docker run -p 3000:3000 --env-file .env rag-assistant
```

On [Coolify](https://coolify.io):

1. New resource → this Git repository → build pack **Dockerfile** (base directory `/`).
2. Port **3000**.
3. Environment variables: the same keys as `.env.example` (mark `LLM_API_KEY` and `DATABASE_URL` as secrets). Postgres needs the pgvector extension, e.g. the `pgvector/pgvector:pg17` image.
4. Persistent storage: mount a volume on `/app/docs` to keep uploaded documents across deploys (and on `/app/data` when `VECTOR_STORE=json`). An empty volume hides the bundled demo documents.
5. After the first deploy, create the schema once from the container terminal: `npm run db:setup:prod` (it also creates the database). Until then the app stays up and healthy, and reindex/chat answer 503 with this hint. Then `POST /rag/reindex` for each tenant.

## Configuration

`.env.example` is the setup used for the demo: chat and embeddings on the NVIDIA API Catalog (one free key works for both). Any OpenAI-compatible provider works by changing the base URL, key and model:

| Provider | Base URL | Chat model | Embedding model |
|---|---|---|---|
| NVIDIA | `https://integrate.api.nvidia.com/v1` | `nvidia/nemotron-3.5-lightning-30b-a3b` | `nvidia/nemotron-3.5-embed-1b` (`EMBED_DIMENSIONS=768`, `EMBED_INPUT_TYPE=true`) |
| OpenAI | `https://api.openai.com/v1` | e.g. `gpt-4o-mini` | `text-embedding-3-small` (`EMBED_DIMENSIONS=768`) |
| Ollama | `http://localhost:11434/v1` | `qwen2.5:7b` | `embeddinggemma` |

Defaults (when unset) target a local Ollama.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `LLM_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible base URL for chat |
| `LLM_API_KEY` | – | API key for chat (not needed for Ollama) |
| `CHAT_MODEL` | `qwen2.5:7b` | Answer model |
| `CHAT_MAX_TOKENS` | `1024` | Max answer tokens |
| `CHAT_EXTRA_BODY` | – | JSON object merged into chat requests (provider-specific options) |
| `EMBED_BASE_URL` / `EMBED_API_KEY` | chat values | Embeddings provider; the chat key is reused only on the same host |
| `EMBED_MODEL` | `embeddinggemma` | Embedding model |
| `EMBED_DIMENSIONS` | – | Requested output size; must match `vector(768)` when set |
| `EMBED_INPUT_TYPE` | `false` | `true` sends `input_type` passage/query (NVIDIA) |
| `EMBED_BATCH_SIZE` | `32` | Texts per embeddings call while indexing |
| `RAG_TOP_K` | `3` | Chunks retrieved per question |
| `VECTOR_STORE` | `json` | `pgvector` or `json` (`.env.example` uses `pgvector`) |
| `DATABASE_URL` | – | Postgres connection string, required for `pgvector` |
| `DOCS_DIR` | `docs` | Root of per-tenant document folders |
| `DATA_DIR` | `data` | Where the `json` store writes per-tenant indexes |

## Database

`sql/001_document_chunk.sql` creates:

| Object | Purpose |
|---|---|
| `vector` extension | pgvector |
| `document_chunk` | one row per chunk: `app_id`, `file_name`, `chunk_index`, `content`, `embed_model`, `embedding vector(768)` |
| `ix_document_chunk_app_id` | tenant filter and reindex delete |
| `ix_document_chunk_embedding_hnsw` | HNSW index with `vector_cosine_ops` |

Retrieval query (`src/rag/vector-store/pg-vector-store.ts`):

```sql
WITH candidate AS MATERIALIZED (
    SELECT app_id, file_name, chunk_index, content,
           embedding <=> $2::vector AS distance      -- cosine distance
      FROM document_chunk
     WHERE app_id = $1 AND embed_model = $4
     ORDER BY distance
     LIMIT $3
)
SELECT * FROM candidate ORDER BY distance;            -- score = 1 - distance
```

## API

| Method | Path | Body / query | Description |
|---|---|---|---|
| GET | `/rag/apps` | – | List tenants (folders in `DOCS_DIR`) |
| GET | `/rag/documents` | `?appId=` | List a tenant's documents |
| POST | `/rag/upload` | multipart `file`, `appId` | Upload a document |
| PUT | `/rag/documents/:filename/replace` | multipart `file`, `appId` | Replace a document |
| DELETE | `/rag/documents/:filename` | `?appId=` | Delete a document |
| POST | `/rag/reindex` | `{ appId }` | Rebuild the tenant's index |
| POST | `/rag/chat` | `{ appId, question }` | `answer`, `sources` and `metrics` as JSON |
| GET | `/rag/chat/stream` | `?appId=&question=` | SSE events: `sources`, `token`, `done` (with `metrics`), `error` |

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
- Metrics are returned and logged, not yet stored or aggregated.
- Fixed-size chunking; heading- or sentence-aware splitting would keep more meaning per chunk.
- Planned: a native Anthropic adapter (Claude's Messages API is not OpenAI-compatible) and hybrid search (full-text + vector).
