export const VECTOR_STORE = Symbol('VECTOR_STORE');

export type VectorStoreKind = 'json' | 'pgvector';

/** One embedded chunk of a tenant document. */
export type ChunkRecord = {
    appId: string;
    file: string;
    chunkIndex: number;
    text: string;
    embedding: number[];
};

/** A retrieved chunk; score is cosine similarity (1 = identical direction). */
export type ScoredChunk = Omit<ChunkRecord, 'embedding'> & {
    score: number;
};

/**
 * Storage + nearest-neighbour search for embedded chunks, isolated per tenant (appId).
 * Implementations: JsonVectorStore (file per tenant, linear scan) and PgVectorStore (Postgres + pgvector, HNSW).
 */
export interface VectorStore {
    readonly kind: VectorStoreKind;

    /** Atomically replace every chunk of a tenant with the given set. */
    replaceTenant(appId: string, embedModel: string, chunks: ChunkRecord[]): Promise<void>;

    /** Top-K chunks of a tenant by cosine similarity, highest score first. */
    search(appId: string, queryEmbedding: number[], topK: number): Promise<ScoredChunk[]>;
}
