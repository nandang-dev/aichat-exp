# RAG Assistant: multi-tenant document Q&A with an embeddable chat widget

A self-hosted retrieval-augmented generation (RAG) service. Each tenant (`appId`) gets its own document folder and vector index. Users then ask questions through a chat page, a REST/SSE API, or a widget that any website can embed with one `<script>` tag. Answers are grounded in the retrieved document chunks, and every answer returns its sources with similarity scores.

It runs entirely on local models through [Ollama](https://ollama.com), so documents never leave the server and there is no per-token cost.

## Architecture

```
                 ┌──────────────── indexing (POST /rag/reindex) ────────────────┐
docs/<appId>/ ──▶ extract text ──▶ chunk 800 chars ──▶ embed in batches ──▶ vector store (one transaction)
 .txt .pdf        (pdf-parse,       150 overlap        (EMBED_MODEL)        pgvector: document_chunk
 .doc .docx        mammoth,                                                 json: data/<appId>_index.json
                   textract)

                 ┌──────────────── answering (POST /rag/chat, GET /rag/chat/stream) ─┐
question ──▶ embed question ──▶ cosine search inside the tenant (HNSW) ──▶ top-K chunks
                                                                          │
         answer + sources ◀── CHAT_MODEL with a grounding system prompt ◀─┘
         (JSON, or SSE: sources first, then tokens)
```

| Layer | Implementation |
|---|---|
| API | NestJS 11 (TypeScript) |
| Embeddings | `embeddinggemma` via Ollama `/api/embed` |
| Generation | `qwen2.5:7b` via Ollama `/api/chat` (blocking or streamed) |
| Vector store | Postgres + pgvector (HNSW, cosine) with plain SQL via `pg`; or one JSON file per tenant (`VECTOR_STORE=json`) |
| Parsing | `pdf-parse` (PDF), `mammoth` (DOCX), `textract` (DOC) |
| Front end | Static HTML: chat page, document manager, widget builder, `widget.js` |

## Design decisions and trade-offs

- **Local models instead of a hosted API.** This keeps private documents on-premise and makes inference free. The cost is answer quality and latency, which depend on the local hardware. Models are set through env vars, so a different Ollama model can be swapped in without code changes.
- **Grounding prompt + visible sources.** The system prompt restricts answers to the retrieved context and tells the model to say so when the answer is missing. Each source is returned with its file, chunk index and score, so a wrong answer can be traced back to retrieval or to generation.
- **pgvector behind a small `VectorStore` interface.** `RagService` only calls `replaceTenant()` and `search()`. `PgVectorStore` is the default; `JsonVectorStore` (linear scan over a file) needs no database and serves as a reference implementation in tests.
- **Plain SQL instead of an ORM.** There are three queries, and the interesting parts (the `<=>` operator, `vector_cosine_ops`, the HNSW index) are pgvector features that ORMs mostly hide or don't support. The schema is a versioned, idempotent script in `backend/sql/`, not generated migrations.
- **Tenant filter + approximate index.** All tenants share one HNSW index. With a `WHERE app_id = ...` filter, a plain HNSW scan can return fewer than K rows, because it filters after finding the nearest neighbours. On pgvector 0.8+ the search turns on `hnsw.iterative_scan = relaxed_order` and re-sorts the candidates in a materialized CTE. The service detects the extension version at startup.
- **Atomic reindex.** A tenant is reindexed with `DELETE` + one `INSERT ... SELECT unnest(...)` in a single transaction, so a failed reindex keeps the old index. Chunks are embedded in batches (`EMBED_BATCH_SIZE`) instead of one HTTP call per chunk.
- **Fail fast on dimension mismatch.** The `vector(768)` column size is read from the catalog at startup, and every embedding is checked against it, so switching `EMBED_MODEL` to a model with another size produces a clear error instead of a failed insert halfway through.
- **Fixed-size character chunks (800 / 150 overlap).** Simple and predictable. Splitting on headings or sentences would preserve meaning better and is a known improvement.
- **Streaming over SSE.** The client receives the sources event first and then the tokens, so the UI can show citations before the answer finishes.

## Running locally

Requirements: Node.js 20.12+, Ollama, and PostgreSQL with the [pgvector](https://github.com/pgvector/pgvector) extension (0.8+ recommended). `qwen2.5:7b` needs about 5 GB of RAM. To try it without Postgres, set `VECTOR_STORE=json`.

```bash
# 1. Models
ollama serve
ollama pull embeddinggemma
ollama pull qwen2.5:7b

# 2. Dependencies (the DOC/DOCX parsers are declared in the root package.json)
npm install
cd backend && npm install

# 3. Config: set DATABASE_URL (or VECTOR_STORE=json)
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
| `EMBED_BATCH_SIZE` | `32` | Texts per `/api/embed` call while indexing |
| `VECTOR_STORE` | `json` | `pgvector` or `json` (`.env.example` uses `pgvector`) |
| `DATABASE_URL` | – | Postgres connection string, required for `pgvector` |
| `DOCS_DIR` | `docs` | Root of per-tenant document folders |
| `DATA_DIR` | `data` | Where the `json` store writes per-tenant indexes |

## Database

`backend/sql/001_document_chunk.sql` creates:

| Object | Purpose |
|---|---|
| `vector` extension | pgvector |
| `document_chunk` | one row per chunk: `app_id`, `file_name`, `chunk_index`, `content`, `embed_model`, `embedding vector(768)` |
| `ix_document_chunk_app_id` | tenant filter and reindex delete |
| `ix_document_chunk_embedding_hnsw` | HNSW index with `vector_cosine_ops` |

Retrieval query (`backend/src/rag/vector-store/pg-vector-store.ts`):

```sql
WITH candidate AS MATERIALIZED (
    SELECT app_id, file_name, chunk_index, content,
           embedding <=> $2::vector AS distance      -- cosine distance
      FROM document_chunk
     WHERE app_id = $1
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
- Fixed-size chunking; heading- or sentence-aware splitting would keep more meaning per chunk.
- Planned: pluggable LLM providers (Ollama, Anthropic, OpenAI) and hybrid search (full-text + vector).
