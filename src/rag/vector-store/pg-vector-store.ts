import {
    InternalServerErrorException,
    Logger,
    ServiceUnavailableException,
    OnModuleDestroy,
    OnModuleInit,
} from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { EmbedModelMismatchError } from './vector-store.interface';
import type { ChunkRecord, ScoredChunk, VectorStore } from './vector-store.interface';

/** Row shape of the search query; property names follow the database columns. */
type DocumentChunkSearchRow = {
    app_id: string;
    file_name: string;
    chunk_index: number;
    content: string;
    distance: number;
};

const SETUP_HINT =
    'Create the schema with `npm run db:setup` (in the Docker image: `npm run db:setup:prod`) against DATABASE_URL.';

/**
 * Postgres + pgvector store with plain parameterized SQL (no ORM).
 * Schema: sql/001_document_chunk.sql (HNSW index with vector_cosine_ops; <=> = cosine distance).
 */
export class PgVectorStore implements VectorStore, OnModuleInit, OnModuleDestroy {
    readonly kind = 'pgvector' as const;

    private readonly logger = new Logger(PgVectorStore.name);
    private readonly pool: Pool;

    /** Dimension of document_chunk.embedding, read from the catalog; 0 until the schema has been verified. */
    private dimensions = 0;

    /**
     * pgvector >= 0.8 can keep scanning the HNSW graph until LIMIT rows pass the WHERE filter.
     * Without it a tenant filter applied after an approximate search can return fewer than top-K rows.
     */
    private iterativeScan = false;

    constructor(connectionString: string) {
        this.pool = new Pool({ connectionString });
    }

    /**
     * Verifies the schema at startup but never blocks it: a missing schema or an unreachable database
     * only logs a warning, so the app (and its health check) stays up and the schema can be created from
     * inside the running container. Vector operations re-check and answer 503 until the schema exists.
     */
    async onModuleInit(): Promise<void> {
        try {
            await this.verifySchema();
        } catch (error: unknown) {
            this.logger.warn(
                `Vector store not ready: ${error instanceof Error ? error.message : String(error)} ` +
                    'The API is up; reindex and chat return 503 until this is fixed.',
            );
        }
    }

    /** Reads pgvector version and embedding dimensions; throws 503 with a setup hint when missing. */
    private async verifySchema(): Promise<void> {
        let extension;
        let column;
        try {
            extension = await this.pool.query<{ extversion: string }>(
                `SELECT extversion FROM pg_extension WHERE extname = 'vector'`,
            );
            // For a vector(n) column, atttypmod holds n.
            column = await this.pool.query<{ atttypmod: number }>(
                `SELECT atttypmod
                   FROM pg_attribute
                  WHERE attrelid = to_regclass('document_chunk')
                    AND attname = 'embedding'
                    AND NOT attisdropped`,
            );
        } catch (error: unknown) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new ServiceUnavailableException(`Cannot reach the database (${detail}). Check DATABASE_URL.`);
        }

        if (extension.rowCount === 0) {
            throw new ServiceUnavailableException(`pgvector extension is not installed. ${SETUP_HINT}`);
        }
        if (column.rowCount === 0) {
            throw new ServiceUnavailableException(`Table document_chunk was not found. ${SETUP_HINT}`);
        }

        const version = extension.rows[0].extversion;
        this.dimensions = column.rows[0].atttypmod;
        this.iterativeScan = isAtLeast(version, 0, 8);

        this.logger.log(
            `pgvector ${version}, embedding dimensions ${this.dimensions}, iterative scan ${this.iterativeScan ? 'on' : 'off (upgrade to 0.8+)'}`,
        );
    }

    /** Lazily (re)verifies the schema, so creating it while the app runs needs no restart. */
    private async ensureReady(): Promise<void> {
        if (this.dimensions === 0) {
            await this.verifySchema();
        }
    }

    async onModuleDestroy(): Promise<void> {
        await this.pool.end();
    }

    async replaceTenant(appId: string, embedModel: string, chunks: ChunkRecord[]): Promise<void> {
        await this.ensureReady();
        chunks.forEach((chunk) => this.assertDimensions(chunk.embedding, chunk.file));

        await this.inTransaction(async (client) => {
            await client.query('DELETE FROM document_chunk WHERE app_id = $1', [appId]);

            if (chunks.length === 0) {
                return;
            }

            // One round trip for the whole tenant: parallel arrays unnested into rows.
            await client.query(
                `INSERT INTO document_chunk (app_id, file_name, chunk_index, content, embed_model, embedding)
                 SELECT $1, t.file_name, t.chunk_index, t.content, $2, t.embedding::vector
                   FROM unnest($3::text[], $4::int[], $5::text[], $6::text[])
                        AS t(file_name, chunk_index, content, embedding)`,
                [
                    appId,
                    embedModel,
                    chunks.map((c) => c.file),
                    chunks.map((c) => c.chunkIndex),
                    chunks.map((c) => c.text),
                    chunks.map((c) => toVectorLiteral(c.embedding)),
                ],
            );
        });
    }

    async search(
        appId: string,
        embedModel: string,
        queryEmbedding: number[],
        topK: number,
    ): Promise<ScoredChunk[]> {
        await this.ensureReady();
        this.assertDimensions(queryEmbedding, 'question');

        // MATERIALIZED keeps the planner from merging the CTE, so the outer ORDER BY
        // restores exact ordering when the index scan returns rows in relaxed order.
        const sql = `
            WITH candidate AS MATERIALIZED (
                SELECT app_id, file_name, chunk_index, content,
                       embedding <=> $2::vector AS distance
                  FROM document_chunk
                 WHERE app_id = $1
                   AND embed_model = $4
                 ORDER BY distance
                 LIMIT $3
            )
            SELECT * FROM candidate ORDER BY distance`;
        const params = [appId, toVectorLiteral(queryEmbedding), topK, embedModel];

        const rows = this.iterativeScan
            ? await this.inTransaction(async (client) => {
                  await client.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
                  return (await client.query<DocumentChunkSearchRow>(sql, params)).rows;
              })
            : (await this.pool.query<DocumentChunkSearchRow>(sql, params)).rows;

        if (rows.length === 0) {
            // Empty tenant, or a tenant indexed with a different model? Tell them apart for a useful error.
            const other = await this.pool.query<{ embed_model: string }>(
                'SELECT embed_model FROM document_chunk WHERE app_id = $1 LIMIT 1',
                [appId],
            );
            if (other.rowCount) {
                throw new EmbedModelMismatchError(appId, other.rows[0].embed_model, embedModel);
            }
        }

        return rows.map((row) => ({
            appId: row.app_id,
            file: row.file_name,
            chunkIndex: row.chunk_index,
            text: row.content,
            score: 1 - Number(row.distance),
        }));
    }

    private assertDimensions(embedding: number[], label: string): void {
        if (embedding.length !== this.dimensions) {
            throw new InternalServerErrorException(
                `Embedding for ${label} has ${embedding.length} dimensions but document_chunk.embedding is vector(${this.dimensions}). ` +
                    'EMBED_MODEL and the table must match; recreate the table with the new size or switch the model back.',
            );
        }
    }

    private async inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }
}

/** pgvector text input format: '[0.1,0.2,...]'. */
function toVectorLiteral(embedding: number[]): string {
    return `[${embedding.join(',')}]`;
}

function isAtLeast(version: string, major: number, minor: number): boolean {
    const [maj, min] = version.split('.').map((part) => Number.parseInt(part, 10));
    return maj > major || (maj === major && min >= minor);
}
