import { Test, TestingModule } from '@nestjs/testing';
import { RagService } from './rag.service';
import { VECTOR_STORE } from './vector-store/vector-store.interface';
import type { VectorStore } from './vector-store/vector-store.interface';

describe('RagService', () => {
  let service: RagService;
  const store: jest.Mocked<VectorStore> = {
    kind: 'json',
    replaceTenant: jest.fn(),
    search: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RagService, { provide: VECTOR_STORE, useValue: store }],
    }).compile();

    service = module.get<RagService>(RagService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('rejects an invalid appId before calling the embedder or the store', async () => {
    await expect(service.searchRelevantChunks('../etc', 'hi')).rejects.toThrow('appId');
    expect(store.search).not.toHaveBeenCalled();
  });
});
