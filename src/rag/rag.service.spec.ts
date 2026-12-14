import { Test, TestingModule } from '@nestjs/testing';
import { RagService } from './rag.service';
import { VECTOR_STORE } from './vector-store/vector-store.interface';
import type { VectorStore } from './vector-store/vector-store.interface';
import { LLM_CLIENT } from './llm/llm-client.interface';
import type { LlmClient } from './llm/llm-client.interface';
import { ApiSourceMcpService } from './mcp/api-source-mcp.service';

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
    chatWithTools: jest.fn(),
    chatStream: jest.fn(),
  };
  const mcpService = {
    listTools: jest.fn().mockReturnValue([]),
    connectInProcess: jest.fn().mockResolvedValue({
      client: { listTools: jest.fn().mockResolvedValue({ tools: [] }) },
      close: jest.fn(),
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RagService,
        { provide: VECTOR_STORE, useValue: store },
        { provide: LLM_CLIENT, useValue: llm },
        { provide: ApiSourceMcpService, useValue: mcpService },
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

  it('lets the model select an MCP tool and uses its result as answer context', async () => {
    const tool = {
      name: 'api_order_lookup_12345678',
      description: 'Returns order status',
      inputSchema: { type: 'object', properties: { order_id: { type: 'string' } } },
    };
    mcpService.listTools.mockReturnValue([tool]);
    const mcpResult = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            source: { name: 'Order Lookup' },
            url: 'https://api.example.com/orders/42',
            status: 200,
            data: { status: 'shipped' },
          }),
        },
      ],
    };
    const callTool = jest.fn().mockResolvedValue(mcpResult);
    mcpService.connectInProcess.mockResolvedValueOnce({
      client: {
        listTools: jest.fn().mockResolvedValue({
          tools: [tool],
        }),
        callTool,
      },
      close: jest.fn(),
    });
    llm.embed.mockResolvedValue([[0.1, 0.2]]);
    store.search.mockResolvedValue([]);
    llm.chatWithTools.mockResolvedValue({
      text: '',
      usage: { inputTokens: 50, outputTokens: 5 },
      toolCalls: [{ name: 'api_order_lookup_12345678', arguments: { order_id: '42' } }],
    });
    llm.chat.mockResolvedValue({
      text: 'Pesanan sudah dikirim.',
      usage: { inputTokens: 15, outputTokens: 4 },
    });

    const result = await service.chat('demo', 'Apa status order 42?');

    expect(callTool).toHaveBeenCalledWith(
      { name: 'api_order_lookup_12345678', arguments: { order_id: '42' } },
      expect.anything(),
    );
    expect(llm.chatWithTools).toHaveBeenCalledWith(
      expect.any(Array),
      [
        expect.objectContaining({
          name: 'api_order_lookup_12345678',
          description: 'Returns order status',
        }),
      ],
    );
    const [answerMessages] = llm.chat.mock.calls[0];
    expect(answerMessages[1].content).toContain('"status":"shipped"');
    expect(result.sources).toContainEqual(
      expect.objectContaining({ type: 'api', name: 'Order Lookup', status: 200 }),
    );
    expect(result.metrics).toMatchObject({ inputTokens: 65, outputTokens: 9 });
  });
});
