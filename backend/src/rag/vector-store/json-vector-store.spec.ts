import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JsonVectorStore, cosineSimilarity } from './json-vector-store';
import type { ChunkRecord } from './vector-store.interface';

const chunk = (appId: string, file: string, embedding: number[]): ChunkRecord => ({
  appId,
  file,
  chunkIndex: 0,
  text: file,
  embedding,
});

describe('cosineSimilarity', () => {
  it('is 1 for the same direction, 0 for orthogonal and 0 for a zero vector', () => {
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('JsonVectorStore', () => {
  let dir: string;
  let store: JsonVectorStore;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-json-store-'));
    store = new JsonVectorStore(dir);
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('returns top-K by similarity, highest first, without embeddings', async () => {
    await store.replaceTenant('demo', 'm', [
      chunk('demo', 'far', [0, 1]),
      chunk('demo', 'near', [1, 0.1]),
      chunk('demo', 'mid', [1, 1]),
    ]);

    const results = await store.search('demo', 'm', [1, 0], 2);

    expect(results.map((r) => r.file)).toEqual(['near', 'mid']);
    expect(results[0]).not.toHaveProperty('embedding');
  });

  it('keeps tenants isolated and replaces a tenant on reindex', async () => {
    await store.replaceTenant('a', 'm', [chunk('a', 'old', [1, 0])]);
    await store.replaceTenant('b', 'm', [chunk('b', 'other', [1, 0])]);
    await store.replaceTenant('a', 'm', [chunk('a', 'new', [1, 0])]);

    expect((await store.search('a', 'm', [1, 0], 5)).map((r) => r.file)).toEqual(['new']);
    expect((await store.search('b', 'm', [1, 0], 5)).map((r) => r.file)).toEqual(['other']);
  });

  it('refuses to compare vectors from a different embedding model', async () => {
    await store.replaceTenant('demo', 'model-a', [chunk('demo', 'x', [1, 0])]);

    await expect(store.search('demo', 'model-b', [1, 0], 3)).rejects.toThrow(
      'built with model-a, but EMBED_MODEL is model-b',
    );
  });

  it('returns an empty list for a tenant that was never indexed', async () => {
    expect(await store.search('missing', 'm', [1, 0], 3)).toEqual([]);
  });
});
