import {
    BadRequestException,
    Inject,
    Injectable,
    InternalServerErrorException,
    NotFoundException,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PDFParse } from 'pdf-parse';
import type { Response } from 'express';
import { parseDocx, parseDoc } from "./parsers/word.parser";
import { LLM_CLIENT } from './llm/llm-client.interface';
import type { ChatMessage, LlmClient, TokenUsage } from './llm/llm-client.interface';
import { VECTOR_STORE } from './vector-store/vector-store.interface';
import type {
    ChunkRecord,
    ScoredChunk,
    VectorStore,
} from './vector-store/vector-store.interface';

/** Per-answer measurements returned to the client and logged, for tracking quality, cost and speed. */
export type AnswerMetrics = {
    chatModel: string;
    embedModel: string;
    vectorStore: string;
    retrievalMs: number;
    generationMs: number;
    inputTokens: number | null;
    outputTokens: number | null;
    topScore: number | null;
};

type DocumentInfo = {
    filename: string;
    size: number;
    updatedAt: string;
};

@Injectable()
export class RagService {
    private readonly topK = Number(process.env.RAG_TOP_K) || 3;

    private readonly docsRootDir = path.resolve(process.env.DOCS_DIR || 'docs');

    constructor(
        @Inject(VECTOR_STORE) private readonly vectorStore: VectorStore,
        @Inject(LLM_CLIENT) private readonly llm: LlmClient,
    ) {}

    private ensureBaseDirs() {
        if (!fs.existsSync(this.docsRootDir)) {
            fs.mkdirSync(this.docsRootDir, { recursive: true });
        }
    }

    listApps(): string[] {
        this.ensureBaseDirs();

        const entries = fs.readdirSync(this.docsRootDir, { withFileTypes: true });

        return entries
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort((a, b) => a.localeCompare(b));
    }

    private validateAppId(appId: string) {
        if (!appId || !/^[a-zA-Z0-9-_]+$/.test(appId)) {
            throw new BadRequestException(
                'appId wajib diisi dan hanya boleh berisi huruf, angka, dash, underscore',
            );
        }
    }

    private getAllowedExtensions() {
        return ['.txt', '.pdf', '.doc', '.docx'];
    }

    private isAllowedFile(filename: string) {
        const ext = path.extname(filename).toLowerCase();
        return this.getAllowedExtensions().includes(ext);
    }

    private validateFilename(filename: string) {
        if (!filename || filename.includes('/') || filename.includes('\\')) {
            throw new BadRequestException('Filename tidak valid');
        }

        if (!this.isAllowedFile(filename)) {
            throw new BadRequestException('Hanya file .txt, .pdf, .doc, dan .docx yang diizinkan');
        }
    }

    private getAppDocsDir(appId: string) {
        this.validateAppId(appId);
        return path.join(this.docsRootDir, appId);
    }

    private ensureAppDocsDir(appId: string) {
        const appDocsDir = this.getAppDocsDir(appId);

        if (!fs.existsSync(appDocsDir)) {
            fs.mkdirSync(appDocsDir, { recursive: true });
        }

        return appDocsDir;
    }

    private chunkText(text: string, chunkSize = 800, overlap = 150): string[] {
        const clean = text.replace(/\s+/g, ' ').trim();
        const chunks: string[] = [];

        let start = 0;
        while (start < clean.length) {
            const end = Math.min(start + chunkSize, clean.length);
            const chunk = clean.slice(start, end).trim();

            if (chunk) {
                chunks.push(chunk);
            }

            if (end === clean.length) {
                break;
            }

            start += chunkSize - overlap;
        }

        return chunks;
    }

    private async extractTextFromFile(filePath: string): Promise<string> {
        const ext = path.extname(filePath).toLowerCase();

        if (ext === '.txt') {
            return fs.readFileSync(filePath, 'utf8');
        }

        if (ext === '.pdf') {
            const buffer = fs.readFileSync(filePath);
            const parser = new PDFParse({ data: buffer });
            try {
                const result = await parser.getText();
                return result.text || '';
            } finally {
                await parser.destroy();
            }
        }

        if (filePath.endsWith('.docx')) {
            return await parseDocx(filePath);
        }

        if (filePath.endsWith('.doc')) {
            return await parseDoc(filePath);
        }

        throw new BadRequestException('Format file tidak didukung');
    }

    listDocuments(appId: string): DocumentInfo[] {
        this.ensureBaseDirs();
        const appDocsDir = this.ensureAppDocsDir(appId);

        const files = fs
            .readdirSync(appDocsDir)
            .filter((file) => this.isAllowedFile(file));

        return files.map((filename) => {
            const fullPath = path.join(appDocsDir, filename);
            const stat = fs.statSync(fullPath);

            return {
                filename,
                size: stat.size,
                updatedAt: stat.mtime.toISOString(),
            };
        });
    }

    saveDocument(appId: string, filename: string, buffer: Buffer) {
        this.ensureBaseDirs();
        this.validateFilename(filename);

        const appDocsDir = this.ensureAppDocsDir(appId);
        const filePath = path.join(appDocsDir, filename);

        fs.writeFileSync(filePath, buffer);

        return {
            message: 'File uploaded',
            appId,
            filename,
        };
    }

    replaceDocument(appId: string, filename: string, buffer: Buffer) {
        this.ensureBaseDirs();
        this.validateFilename(filename);

        const appDocsDir = this.ensureAppDocsDir(appId);
        const filePath = path.join(appDocsDir, filename);

        if (!fs.existsSync(filePath)) {
            throw new NotFoundException('File tidak ditemukan');
        }

        fs.writeFileSync(filePath, buffer);

        return {
            message: 'File replaced',
            appId,
            filename,
        };
    }

    deleteDocument(appId: string, filename: string) {
        this.ensureBaseDirs();
        this.validateFilename(filename);

        const appDocsDir = this.ensureAppDocsDir(appId);
        const filePath = path.join(appDocsDir, filename);

        if (!fs.existsSync(filePath)) {
            throw new NotFoundException('File tidak ditemukan');
        }

        fs.unlinkSync(filePath);

        return {
            message: 'File deleted',
            appId,
            filename,
        };
    }

    async buildIndex(appId: string) {
        this.ensureBaseDirs();

        const appDocsDir = this.ensureAppDocsDir(appId);
        const files = fs
            .readdirSync(appDocsDir)
            .filter((file) => this.isAllowedFile(file));

        if (files.length === 0) {
            throw new InternalServerErrorException(
                `Tidak ada file .txt atau .pdf di folder docs/${appId}`,
            );
        }

        const pending: Omit<ChunkRecord, 'embedding'>[] = [];
        const indexedFiles: string[] = [];

        for (const file of files) {
            const fullPath = path.join(appDocsDir, file);
            const extractedText = await this.extractTextFromFile(fullPath);

            if (!extractedText.trim()) {
                console.warn(`Skip file kosong / tidak terbaca: ${file}`);
                continue;
            }

            this.chunkText(extractedText).forEach((text, chunkIndex) =>
                pending.push({ appId, file, chunkIndex, text }),
            );
            indexedFiles.push(file);
        }

        const startedAt = Date.now();
        const embeddings = await this.llm.embed(
            pending.map((chunk) => chunk.text),
            'passage',
        );
        const chunks: ChunkRecord[] = pending.map((chunk, i) => ({
            ...chunk,
            embedding: embeddings[i],
        }));

        await this.vectorStore.replaceTenant(appId, this.llm.embedModel, chunks);

        console.log(
            `Indexed [${appId}] ${chunks.length} chunks from ${indexedFiles.length} files into ${this.vectorStore.kind} in ${Date.now() - startedAt} ms`,
        );

        return {
            message: 'Index berhasil dibuat',
            appId,
            vectorStore: this.vectorStore.kind,
            totalChunks: chunks.length,
            files: indexedFiles,
        };
    }

    async searchRelevantChunks(
        appId: string,
        question: string,
        topK = 3,
    ): Promise<ScoredChunk[]> {
        this.validateAppId(appId);

        const [questionEmbedding] = await this.llm.embed([question], 'query');
        const results = await this.vectorStore.search(
            appId,
            this.llm.embedModel,
            questionEmbedding,
            topK,
        );

        if (results.length === 0) {
            throw new InternalServerErrorException(
                `Index kosong untuk ${appId}. Jalankan /rag/reindex dulu`,
            );
        }

        return results;
    }

    private buildMessages(
        appId: string,
        question: string,
        contextChunks: ScoredChunk[],
    ): ChatMessage[] {
        const contextText = contextChunks
            .map(
                (chunk, idx) =>
                    `[Source ${idx + 1} | ${chunk.file} | score=${chunk.score.toFixed(4)}]\n${chunk.text}`,
            )
            .join('\n\n');

        return [
            {
                role: 'system',
                content: [
                    `You are the AI assistant for the "${appId}" knowledge base.`,
                    'Answer ONLY from the document context provided in the user message.',
                    'If the answer is not in the context, say you could not find that information in the documents. Never invent facts.',
                    'Reply in the same language as the question.',
                ].join(' '),
            },
            {
                role: 'user',
                content: `Question:\n${question}\n\nDocument context:\n${contextText}`,
            },
        ];
    }

    async chat(appId: string, question: string) {
        if (!question?.trim()) {
            throw new BadRequestException('question wajib diisi');
        }

        const retrievalStart = Date.now();
        const relevantChunks = await this.searchRelevantChunks(appId, question, this.topK);
        const retrievalMs = Date.now() - retrievalStart;

        const generationStart = Date.now();
        const result = await this.llm.chat(this.buildMessages(appId, question, relevantChunks));
        const metrics = this.metrics(relevantChunks, retrievalMs, Date.now() - generationStart, result.usage);
        this.logAnswer(appId, question, metrics);

        return {
            appId,
            answer: result.text,
            sources: toSources(relevantChunks),
            metrics,
        };
    }

    /** Server-sent events: `sources`, then `token`s, then `done` with metrics. Errors are reported by the controller. */
    async streamChat(appId: string, question: string, res: Response) {
        const retrievalStart = Date.now();
        const relevantChunks = await this.searchRelevantChunks(appId, question, this.topK);
        const retrievalMs = Date.now() - retrievalStart;

        writeEvent(res, { type: 'sources', data: toSources(relevantChunks) });

        const generationStart = Date.now();
        const usage = await this.llm.chatStream(
            this.buildMessages(appId, question, relevantChunks),
            (token) => writeEvent(res, { type: 'token', data: token }),
        );
        const metrics = this.metrics(relevantChunks, retrievalMs, Date.now() - generationStart, usage);
        this.logAnswer(appId, question, metrics);

        writeEvent(res, { type: 'done', metrics });
        res.end();
    }

    private metrics(
        chunks: ScoredChunk[],
        retrievalMs: number,
        generationMs: number,
        usage: TokenUsage | null,
    ): AnswerMetrics {
        return {
            chatModel: this.llm.chatModel,
            embedModel: this.llm.embedModel,
            vectorStore: this.vectorStore.kind,
            retrievalMs,
            generationMs,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
            topScore: chunks[0]?.score ?? null,
        };
    }

    private logAnswer(appId: string, question: string, metrics: AnswerMetrics) {
        console.log(
            `[answer] app=${appId} retrieval=${metrics.retrievalMs}ms generation=${metrics.generationMs}ms ` +
                `tokens=${metrics.inputTokens ?? '?'}/${metrics.outputTokens ?? '?'} topScore=${metrics.topScore?.toFixed(3) ?? '-'} ` +
                `model=${metrics.chatModel} q="${question.slice(0, 80)}"`,
        );
    }
}

function toSources(chunks: ScoredChunk[]) {
    return chunks.map((item) => ({
        file: item.file,
        chunkIndex: item.chunkIndex,
        score: item.score,
        text: item.text,
    }));
}

function writeEvent(res: Response, event: Record<string, unknown>) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
}
