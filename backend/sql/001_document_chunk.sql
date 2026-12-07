-- Vector store for the RAG assistant (VECTOR_STORE=pgvector).
-- Safe to run more than once. Run with `npm run db:setup` or `psql "$DATABASE_URL" -f sql/001_document_chunk.sql`.
-- Requires the pgvector extension (https://github.com/pgvector/pgvector); 0.8+ recommended for iterative index scans.

CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document chunk. app_id is the tenant.
-- vector(768) matches embeddinggemma. When EMBED_MODEL changes to a model with another dimension,
-- recreate the table with the new size; the API refuses to start or index on a mismatch.
CREATE TABLE IF NOT EXISTS document_chunk (
    id           bigserial    PRIMARY KEY,
    app_id       text         NOT NULL,
    file_name    text         NOT NULL,
    chunk_index  integer      NOT NULL,
    content      text         NOT NULL,
    embed_model  text         NOT NULL,
    embedding    vector(768)  NOT NULL,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT uq_document_chunk_app_file_chunk UNIQUE (app_id, file_name, chunk_index)
);

-- Tenant filter used by every query and by reindexing (DELETE ... WHERE app_id = $1).
CREATE INDEX IF NOT EXISTS ix_document_chunk_app_id
    ON document_chunk (app_id);

-- Approximate nearest-neighbour index for cosine distance (the <=> operator).
CREATE INDEX IF NOT EXISTS ix_document_chunk_embedding_hnsw
    ON document_chunk USING hnsw (embedding vector_cosine_ops);
