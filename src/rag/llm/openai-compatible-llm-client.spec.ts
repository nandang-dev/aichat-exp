import { OpenAiCompatibleLlmClient } from './openai-compatible-llm-client';

type MockChatRequest = {
  tool_choice?: string;
  tools?: Array<{
    type: string;
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  }>;
};

type MockChatCompletion = {
  choices: Array<{
    message: {
      content: null;
      tool_calls: Array<{
        type: 'function';
        function: { name: string; arguments: string };
      }>;
    };
  }>;
  usage: { prompt_tokens: number; completion_tokens: number };
};

describe('OpenAiCompatibleLlmClient tool calling', () => {
  it('sends generated tools to the provider and parses selected tool arguments', async () => {
    const client = new OpenAiCompatibleLlmClient({
      chat: {
        baseURL: 'https://llm.example.com/v1',
        apiKey: 'test-key',
        model: 'test-model',
        maxTokens: 512,
        extraBody: {},
      },
      embed: {
        baseURL: 'https://llm.example.com/v1',
        apiKey: 'test-key',
        model: 'test-embed',
        batchSize: 8,
        sendInputType: false,
      },
    });
    let receivedRequest: MockChatRequest | undefined;
    const completion: MockChatCompletion = {
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              {
                type: 'function',
                function: {
                  name: 'api_order_lookup_12345678',
                  arguments: '{"order_id":"ORD-42"}',
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 40, completion_tokens: 10 },
    };
    const create = jest.fn(
      async (params: MockChatRequest): Promise<MockChatCompletion> => {
        receivedRequest = params;
        return completion;
      },
    );
    Object.defineProperty(client, 'chatApi', {
      value: { chat: { completions: { create } } },
    });

    const result = await client.chatWithTools(
      [{ role: 'user', content: 'Find order ORD-42' }],
      [
        {
          name: 'api_order_lookup_12345678',
          description: 'Look up an order',
          inputSchema: {
            type: 'object',
            properties: { order_id: { type: 'string' } },
            required: ['order_id'],
          },
        },
      ],
    );

    expect(receivedRequest?.tool_choice).toBe('auto');
    expect(receivedRequest?.tools?.[0]).toEqual({
      type: 'function',
      function: {
        name: 'api_order_lookup_12345678',
        description: 'Look up an order',
        parameters: {
          type: 'object',
          properties: { order_id: { type: 'string' } },
          required: ['order_id'],
        },
      },
    });
    expect(result.toolCalls).toEqual([
      { name: 'api_order_lookup_12345678', arguments: { order_id: 'ORD-42' } },
    ]);
    expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 10 });
  });
});
