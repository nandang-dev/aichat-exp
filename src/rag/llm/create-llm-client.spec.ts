import OpenAI from 'openai';
import { createLlmClient } from './create-llm-client';

jest.mock('openai');
const keysUsed = () => (OpenAI as unknown as jest.Mock).mock.calls.map(([options]) => (options as { apiKey: string }).apiKey);

describe('createLlmClient', () => {
  it('defaults to a local Ollama with embeddinggemma and qwen2.5:7b', () => {
    const client = createLlmClient({});
    expect(client.chatModel).toBe('qwen2.5:7b');
    expect(client.embedModel).toBe('embeddinggemma');
  });

  it('reads models from env', () => {
    const client = createLlmClient({
      CHAT_MODEL: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      EMBED_MODEL: 'nvidia/nemotron-3.5-embed-1b',
    });
    expect(client.chatModel).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(client.embedModel).toBe('nvidia/nemotron-3.5-embed-1b');
  });

  it('rejects CHAT_EXTRA_BODY that is not a JSON object', () => {
    expect(() => createLlmClient({ CHAT_EXTRA_BODY: '[1,2]' })).toThrow('CHAT_EXTRA_BODY must be a JSON object');
    expect(() => createLlmClient({ CHAT_EXTRA_BODY: '{oops' })).toThrow('CHAT_EXTRA_BODY must be a JSON object');
  });

  describe('embeddings API key', () => {
    beforeEach(() => (OpenAI as unknown as jest.Mock).mockClear());

    it('reuses the chat key when embeddings go to the same host', () => {
      createLlmClient({
        LLM_BASE_URL: 'https://integrate.api.nvidia.com/v1',
        LLM_API_KEY: 'chat-key',
        EMBED_BASE_URL: 'https://integrate.api.nvidia.com/v1',
      });
      expect(keysUsed()).toEqual(['chat-key']);
    });

    it('uses EMBED_API_KEY when set', () => {
      createLlmClient({
        LLM_BASE_URL: 'https://integrate.api.nvidia.com/v1',
        LLM_API_KEY: 'chat-key',
        EMBED_API_KEY: 'embed-key',
      });
      expect(keysUsed()).toEqual(['chat-key', 'embed-key']);
    });

    it('never forwards the chat key to a different embeddings host', () => {
      createLlmClient({
        LLM_BASE_URL: 'https://integrate.api.nvidia.com/v1',
        LLM_API_KEY: 'chat-key',
        EMBED_BASE_URL: 'http://localhost:11434/v1',
      });
      expect(keysUsed()).toEqual(['chat-key', 'none']);
    });
  });
});
