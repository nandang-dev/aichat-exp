import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { ApiSourceService } from '../api-source/api-source.service';
import { TenantApiKeyGuard } from '../api-key/tenant-api-key.guard';
import { TenantApiKeyService } from '../api-key/tenant-api-key.service';
import { McpController } from './mcp.controller';
import { ApiSourceMcpService } from './api-source-mcp.service';

describe('McpController', () => {
  let app: Awaited<ReturnType<TestingModule['createNestApplication']>>;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-mcp-http-'));
    process.env.DATA_DIR = dataDir;
    const module: TestingModule = await Test.createTestingModule({
      controllers: [McpController],
      providers: [
        ApiSourceService,
        ApiSourceMcpService,
        TenantApiKeyService,
        TenantApiKeyGuard,
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('requires a tenant key and exposes only the authenticated tenant MCP tools', async () => {
    const apiSources = app.get(ApiSourceService);
    const apiKeys = app.get(TenantApiKeyService);
    apiSources.create('tenant-a', {
      name: 'Order Lookup',
      description: 'Looks up an order',
      url: 'https://api.example.com/orders/{order_id}',
      authType: 'none',
      authIn: 'header',
      parameters: [
        { name: 'order_id', description: 'Order identifier', required: true },
      ],
      enabled: true,
    });
    const tenantKey = apiKeys.create('tenant-a', 'MCP test key');

    await request(app.getHttpServer())
      .post('/mcp/tenant-a')
      .send({})
      .expect(401);

    await request(app.getHttpServer())
      .post('/mcp/tenant-b')
      .set('Authorization', `Bearer ${tenantKey.key}`)
      .send({})
      .expect(403);

    const initialize = await request(app.getHttpServer())
      .post('/mcp/tenant-a')
      .set('Authorization', `Bearer ${tenantKey.key}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      })
      .expect(200);
    const initializeResult = readRecord(
      readRecord(parseMcpEvent(initialize.text)).result,
    );
    const serverInfo = readRecord(initializeResult.serverInfo);
    expect(serverInfo.name).toBe('rag-api-sources');

    const tools = await request(app.getHttpServer())
      .post('/mcp/tenant-a')
      .set('Authorization', `Bearer ${tenantKey.key}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', '2025-03-26')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
      .expect(200);
    const toolsResult = readRecord(
      readRecord(parseMcpEvent(tools.text)).result,
    );
    const toolList: unknown = toolsResult.tools;
    if (!Array.isArray(toolList))
      throw new Error('MCP tool list response is invalid');
    expect(toolList).toHaveLength(1);
    expect(readRecord(toolList[0]).name).toMatch(/^api_order_lookup_/);
  });
});

function parseMcpEvent(text: string): unknown {
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  if (!data) throw new Error('MCP response did not contain a data event');
  const parsed: unknown = JSON.parse(data.slice('data: '.length));
  return parsed;
}

function readRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('MCP response contained an invalid object');
  }
  return value;
}
