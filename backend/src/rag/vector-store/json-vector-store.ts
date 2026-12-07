import * as fs from 'fs';
import * as path from 'path';
import { EmbedModelMismatchError } from './vector-store.interface';
import type { ChunkRecord, ScoredChunk, VectorStore } from './vector-store.interface';

type JsonIndexFile = {
    embedModel: string;
    chunks: ChunkRecord[];
};

/**
 * Zero-dependency store: one JSON file per tenant, brute-force cosine similarity.
 * Good for demos and a few thousand chunks per tenant; search is O(n) per question.
 */
export class JsonVectorStore implements VectorStore {
    readonly kind = 'json' as const;

    constructor(private readonly dataDir: string) {}

    replaceTenant(appId: string, embedModel: string, chunks: ChunkRecord[]): Promise<void> {
        fs.mkdirSync(this.dataDir, { recursive: true });

        // Write to a temp file first so a failed write never leaves a half-written index.
        const indexPath = this.indexPath(appId);
        const tmpPath = `${indexPath}.tmp`;
        const file: JsonIndexFile = { embedModel, chunks };
        fs.writeFileSync(tmpPath, JSON.stringify(file), 'utf8');
        fs.renameSync(tmpPath, indexPath);

        return Promise.resolve();
    }

    search(appId: string, embedModel: string, queryEmbedding: number[], topK: number): Promise<ScoredChunk[]> {
        const indexPath = this.indexPath(appId);
        if (!fs.existsSync(indexPath)) {
            return Promise.resolve([]);
        }

        const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as JsonIndexFile | ChunkRecord[];
        // Files written before the model was recorded are a bare array: treat the model as unknown.
        const indexedWith = Array.isArray(parsed) ? 'an unknown model' : parsed.embedModel;
        if (indexedWith !== embedModel) {
            return Promise.reject(new EmbedModelMismatchError(appId, indexedWith, embedModel));
        }
        const chunks = (parsed as JsonIndexFile).chunks;

        const scored: ScoredChunk[] = chunks.map(({ embedding, ...chunk }) => ({
            ...chunk,
            score: cosineSimilarity(queryEmbedding, embedding),
        }));

        scored.sort((a, b) => b.score - a.score);
        return Promise.resolve(scored.slice(0, topK));
    }

    private indexPath(appId: string): string {
        return path.join(this.dataDir, `${appId}_index.json`);
    }
}

export function cosineSimilarity(a: number[], b: number[]): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }

    if (normA === 0 || normB === 0) {
        return 0;
    }

    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
