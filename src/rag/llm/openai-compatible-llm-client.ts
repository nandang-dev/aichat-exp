import { InternalServerErrorException } from '@nestjs/common';
import OpenAI from 'openai';
import type {
    ChatCompletionCreateParamsNonStreaming,
    ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions';
import type { EmbeddingCreateParams } from 'openai/resources/embeddings';
import type {
    ChatMessage,
    ChatTool,
    ChatToolResult,
    ChatResult,
    EmbeddingInputType,
    LlmClient,
    TokenUsage,
} from './llm-client.interface';

export type OpenAiCompatibleConfig = {
    chat: {
        baseURL: string;
        apiKey: string;
        model: string;
        maxTokens: number;
        /** Provider-specific request fields, e.g. {"chat_template_kwargs":{"enable_thinking":false}} for NVIDIA Nemotron. */
        extraBody: Record<string, unknown>;
    };
    embed: {
        baseURL: string;
        apiKey: string;
        model: string;
        batchSize: number;
        /** Sent only when set; requires a model with adjustable output size (OpenAI text-embedding-3, NVIDIA Nemotron embed). */
        dimensions?: number;
        /** Send input_type passage/query for asymmetric models (NVIDIA). */
        sendInputType: boolean;
    };
};

/**
 * One adapter for every OpenAI-compatible API: OpenAI, NVIDIA API Catalog / NIM, Ollama (/v1), Groq, OpenRouter, vLLM.
 * Chat and embeddings can point at different providers.
 */
export class OpenAiCompatibleLlmClient implements LlmClient {
    readonly chatModel: string;
    readonly embedModel: string;

    private readonly chatApi: OpenAI;
    private readonly embedApi: OpenAI;

    constructor(private readonly config: OpenAiCompatibleConfig) {
        this.chatModel = config.chat.model;
        this.embedModel = config.embed.model;
        this.chatApi = new OpenAI({ baseURL: config.chat.baseURL, apiKey: config.chat.apiKey });
        this.embedApi =
            config.embed.baseURL === config.chat.baseURL && config.embed.apiKey === config.chat.apiKey
                ? this.chatApi
                : new OpenAI({ baseURL: config.embed.baseURL, apiKey: config.embed.apiKey });
    }

    async embed(texts: string[], inputType: EmbeddingInputType): Promise<number[][]> {
        const { model, batchSize, dimensions, sendInputType } = this.config.embed;
        const embeddings: number[][] = [];

        for (let i = 0; i < texts.length; i += batchSize) {
            const params: EmbeddingCreateParams & { input_type?: EmbeddingInputType } = {
                model,
                input: texts.slice(i, i + batchSize),
                encoding_format: 'float',
                ...(dimensions ? { dimensions } : {}),
                ...(sendInputType ? { input_type: inputType } : {}),
            };

            const response = await this.call('Embedding', () => this.embedApi.embeddings.create(params));

            // Keep input order even if a provider returns items out of order.
            response.data
                .sort((a, b) => a.index - b.index)
                .forEach((item) => embeddings.push(item.embedding));
        }

        return embeddings;
    }

    async chat(messages: ChatMessage[]): Promise<ChatResult> {
        const params = {
            ...this.config.chat.extraBody,
            model: this.config.chat.model,
            max_tokens: this.config.chat.maxTokens,
            messages,
            stream: false,
        } as ChatCompletionCreateParamsNonStreaming;

        const completion = await this.call('Chat', () => this.chatApi.chat.completions.create(params));

        return {
            text: completion.choices[0]?.message?.content ?? '',
            usage: toUsage(completion.usage),
        };
    }

    async chatWithTools(messages: ChatMessage[], tools: ChatTool[]): Promise<ChatToolResult> {
        const params = {
            ...this.config.chat.extraBody,
            model: this.config.chat.model,
            max_tokens: this.config.chat.maxTokens,
            messages,
            tools: tools.map((tool) => ({
                type: 'function' as const,
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.inputSchema,
                },
            })),
            tool_choice: 'auto',
            parallel_tool_calls: true,
        } as ChatCompletionCreateParamsNonStreaming;

        const completion = await this.call('Chat', () => this.chatApi.chat.completions.create(params));
        const message = completion.choices[0]?.message;
        const toolCalls = (message?.tool_calls || []).map((toolCall) => {
            if (toolCall.type !== 'function') {
                throw new InternalServerErrorException('The chat provider returned an unsupported tool call');
            }
            let args: unknown;
            try {
                args = JSON.parse(toolCall.function.arguments);
            } catch {
                throw new InternalServerErrorException(
                    `The chat provider returned invalid arguments for tool "${toolCall.function.name}"`,
                );
            }
            if (!args || typeof args !== 'object' || Array.isArray(args)) {
                throw new InternalServerErrorException(
                    `The chat provider returned non-object arguments for tool "${toolCall.function.name}"`,
                );
            }
            return { name: toolCall.function.name, arguments: args as Record<string, unknown> };
        });

        return {
            text: message?.content ?? '',
            toolCalls,
            usage: toUsage(completion.usage),
        };
    }

    async chatStream(messages: ChatMessage[], onToken: (token: string) => void): Promise<TokenUsage | null> {
        const params = {
            ...this.config.chat.extraBody,
            model: this.config.chat.model,
            max_tokens: this.config.chat.maxTokens,
            messages,
            stream: true,
            stream_options: { include_usage: true },
        } as ChatCompletionCreateParamsStreaming;

        const stream = await this.call('Chat', () => this.chatApi.chat.completions.create(params));

        let usage: TokenUsage | null = null;
        for await (const chunk of stream) {
            const token = chunk.choices[0]?.delta?.content;
            if (token) {
                onToken(token);
            }
            // With include_usage the final chunk has no choices and carries the totals.
            if (chunk.usage) {
                usage = toUsage(chunk.usage);
            }
        }

        return usage;
    }

    /** Turns SDK errors into a readable message that names the provider call and model. */
    private async call<T>(what: 'Chat' | 'Embedding', request: () => Promise<T>): Promise<T> {
        try {
            return await request();
        } catch (error: unknown) {
            const model = what === 'Chat' ? this.config.chat.model : this.config.embed.model;
            const detail = error instanceof OpenAI.APIError ? `${error.status ?? ''} ${error.message}`.trim() : String(error);
            throw new InternalServerErrorException(`${what} request to ${model} failed: ${detail}`);
        }
    }
}

function toUsage(usage: { prompt_tokens: number; completion_tokens: number } | null | undefined): TokenUsage | null {
    return usage ? { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } : null;
}
