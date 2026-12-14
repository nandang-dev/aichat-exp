import * as path from 'path';
import { Module } from '@nestjs/common';
import { RagController } from './rag.controller';
import { RagService } from './rag.service';
import { createLlmClient } from './llm/create-llm-client';
import { LLM_CLIENT } from './llm/llm-client.interface';
import { JsonVectorStore } from './vector-store/json-vector-store';
import { PgVectorStore } from './vector-store/pg-vector-store';
import { VECTOR_STORE, VectorStore } from './vector-store/vector-store.interface';
import { ApiSourceService } from './api-source/api-source.service';
import { TenantApiKeyService } from './api-key/tenant-api-key.service';
import { TenantApiKeyController } from './api-key/tenant-api-key.controller';
import { TenantApiKeyAdminGuard, TenantApiKeyGuard } from './api-key/tenant-api-key.guard';
import { ApiSourceMcpService } from './mcp/api-source-mcp.service';
import { McpController } from './mcp/mcp.controller';

/** Picks the vector store from VECTOR_STORE (json | pgvector). */
function createVectorStore(): VectorStore {
  const kind = (process.env.VECTOR_STORE || 'json').toLowerCase();

  if (kind === 'pgvector') {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('VECTOR_STORE=pgvector requires DATABASE_URL');
    }
    return new PgVectorStore(connectionString);
  }

  if (kind === 'json') {
    return new JsonVectorStore(path.resolve(process.env.DATA_DIR || 'data'));
  }

  throw new Error(`Unknown VECTOR_STORE "${kind}" (expected json or pgvector)`);
}

@Module({
  controllers: [RagController, TenantApiKeyController, McpController],
  providers: [
    RagService,
    ApiSourceService,
    TenantApiKeyService,
    TenantApiKeyGuard,
    TenantApiKeyAdminGuard,
    ApiSourceMcpService,
    { provide: VECTOR_STORE, useFactory: createVectorStore },
    { provide: LLM_CLIENT, useFactory: () => createLlmClient() },
  ],
})
export class RagModule {}
