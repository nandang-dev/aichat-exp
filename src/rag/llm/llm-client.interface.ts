export const LLM_CLIENT = Symbol('LLM_CLIENT');

export type ChatMessage = {
    role: 'system' | 'user' | 'assistant';
    content: string;
};

/**
 * Asymmetric embedding models (e.g. NVIDIA NeMo Retriever) encode documents and questions differently.
 * Symmetric models ignore this.
 */
export type EmbeddingInputType = 'passage' | 'query';

export type TokenUsage = {
    inputTokens: number;
    outputTokens: number;
};

export type ChatResult = {
    text: string;
    usage: TokenUsage | null;
};

export type ChatTool = {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
};

export type ChatToolCall = {
    name: string;
    arguments: Record<string, unknown>;
};

export type ChatToolResult = ChatResult & {
    toolCalls: ChatToolCall[];
};

/** Chat + embeddings against one LLM backend. */
export interface LlmClient {
    readonly chatModel: string;
    readonly embedModel: string;

    embed(texts: string[], inputType: EmbeddingInputType): Promise<number[][]>;

    chat(messages: ChatMessage[]): Promise<ChatResult>;

    chatWithTools(messages: ChatMessage[], tools: ChatTool[]): Promise<ChatToolResult>;

    /** Streams answer tokens to onToken; resolves with token usage when the provider reports it. */
    chatStream(messages: ChatMessage[], onToken: (token: string) => void): Promise<TokenUsage | null>;
}
