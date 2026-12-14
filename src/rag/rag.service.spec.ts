import { Test, TestingModule } from '@nestjs/testing';
import { RagService } from './rag.service';
import { VECTOR_STORE } from './vector-store/vector-store.interface';
import type { VectorStore } from './vector-store/vector-store.interface';
import { LLM_CLIENT } from './llm/llm-client.interface';
import type { LlmClient } from './llm/llm-client.interface';
import { ApiSourceService } from './api-source/api-source.service';

describe('RagService', () => {
  let service: RagService;
  const store: jest.Mocked<VectorStore> = {
    kind: 'json',
    replaceTenant: jest.fn(),
    search: jest.fn(),
  };
  const llm: jest.Mocked<LlmClient> = {
    chatModel: 'chat-model',
    embedModel: 'embed-model',
    embed: jest.fn(),
    chat: jest.fn(),
    chatStream: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RagService,
        { provide: VECTOR_STORE, useValue: store },
        { provide: LLM_CLIENT, useValue: llm },
        {
          provide: ApiSourceService,
          useValue: {
            list: jest.fn().mockReturnValue([]),
            call: jest.fn(),
          },
        },
      ],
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

  it('embeds the question as a query, searches with the embed model and returns answer, sources and metrics', async () => {
    llm.embed.mockResolvedValue([[0.1, 0.2]]);
    store.search.mockResolvedValue([
      { appId: 'demo', file: 'faq.txt', chunkIndex: 0, text: 'Opened beans: no returns.', score: 0.82 },
    ]);
    llm.chat.mockResolvedValue({ text: 'No.', usage: { inputTokens: 120, outputTokens: 3 } });

    const result = await service.chat('demo', 'Can I return opened beans?');

    expect(llm.embed).toHaveBeenCalledWith(['Can I return opened beans?'], 'query');
    expect(store.search).toHaveBeenCalledWith('demo', 'embed-model', [0.1, 0.2], 3);
    expect(result.answer).toBe('No.');
    expect(result.sources[0].file).toBe('faq.txt');
    expect(result.metrics).toMatchObject({
      chatModel: 'chat-model',
      inputTokens: 120,
      outputTokens: 3,
      topScore: 0.82,
    });

    const [messages] = llm.chat.mock.calls[0];
    expect(messages[0].role).toBe('system');
    expect(messages[1].content).toContain('Opened beans: no returns.');
  });
});
