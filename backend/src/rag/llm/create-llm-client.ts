import type { LlmClient } from './llm-client.interface';
import { OpenAiCompatibleLlmClient } from './openai-compatible-llm-client';

const DEFAULT_BASE_URL = 'http://localhost:11434/v1'; // Ollama's OpenAI-compatible endpoint

/** Builds the LLM client from env; defaults run against a local Ollama. See backend/.env.example. */
export function createLlmClient(env: NodeJS.ProcessEnv = process.env): LlmClient {
    const chatBaseURL = env.LLM_BASE_URL || DEFAULT_BASE_URL;
    // Ollama ignores the key, but the SDK requires a non-empty value.
    const chatApiKey = env.LLM_API_KEY || 'ollama';

    return new OpenAiCompatibleLlmClient({
        chat: {
            baseURL: chatBaseURL,
            apiKey: chatApiKey,
            model: env.CHAT_MODEL || 'qwen2.5:7b',
            maxTokens: positiveInt(env.CHAT_MAX_TOKENS, 1024),
            extraBody: parseJsonObject('CHAT_EXTRA_BODY', env.CHAT_EXTRA_BODY),
        },
        embed: {
            baseURL: env.EMBED_BASE_URL || chatBaseURL,
            apiKey: embedApiKey(env, chatBaseURL, chatApiKey),
            model: env.EMBED_MODEL || 'embeddinggemma',
            batchSize: positiveInt(env.EMBED_BATCH_SIZE, 32),
            dimensions: env.EMBED_DIMENSIONS ? positiveInt(env.EMBED_DIMENSIONS, 0) : undefined,
            sendInputType: env.EMBED_INPUT_TYPE === 'true',
        },
    });
}

/**
 * EMBED_API_KEY when set; otherwise reuse the chat key, but only for the same host:
 * the chat key is never forwarded to a different embeddings host (e.g. an NVIDIA key to a local Ollama).
 */
function embedApiKey(env: NodeJS.ProcessEnv, chatBaseURL: string, chatApiKey: string): string {
    if (env.EMBED_API_KEY) {
        return env.EMBED_API_KEY;
    }
    const embedBaseURL = env.EMBED_BASE_URL || chatBaseURL;
    return sameHost(embedBaseURL, chatBaseURL) ? chatApiKey : 'none';
}

function sameHost(a: string, b: string): boolean {
    try {
        return new URL(a).host === new URL(b).host;
    } catch {
        return a === b;
    }
}

function positiveInt(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseJsonObject(name: string, value: string | undefined): Record<string, unknown> {
    if (!value) {
        return {};
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        throw new Error(`${name} must be a JSON object, got: ${value}`);
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error(`${name} must be a JSON object, got: ${value}`);
    }

    return parsed as Record<string, unknown>;
}
