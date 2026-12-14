import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ApiSourceService } from '../api-source/api-source.service';
import { ApiSourceMcpService } from './api-source-mcp.service';

describe('ApiSourceMcpService', () => {
  let dataDir: string;
  const originalFetch = global.fetch;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-mcp-tools-'));
    process.env.DATA_DIR = dataDir;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('exposes configured APIs as MCP tools and executes them through tools/call', async () => {
    const apiSources = new ApiSourceService();
    apiSources.create('demo', {
      name: 'Order Lookup',
      description: 'Returns the status of an order',
      url: 'https://api.example.com/orders/{order_id}',
      authType: 'none',
      authIn: 'header',
      parameters: [
        { name: 'order_id', description: 'Order identifier', required: true },
      ],
      enabled: true,
    });
    const fetchMock: jest.MockedFunction<typeof fetch> = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ status: 'shipped' }), { status: 200 }),
      );
    global.fetch = fetchMock;

    const mcpService = new ApiSourceMcpService(apiSources);
    const server = mcpService.createServer('demo');
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toMatch(/^api_order_lookup_/);
      expect(tools[0].inputSchema.required).toEqual(['order_id']);

      const result = await client.callTool(
        { name: tools[0].name, arguments: { order_id: 'ORD-42' } },
        CallToolResultSchema,
      );
      expect(result.isError).not.toBe(true);
      const [calledUrl, calledOptions] = fetchMock.mock.calls[0];
      if (!(calledUrl instanceof URL))
        throw new Error('Expected API request URL');
      expect(calledUrl.toString()).toBe(
        'https://api.example.com/orders/ORD-42',
      );
      expect(calledOptions?.method).toBe('GET');
      if (!Array.isArray(result.content))
        throw new Error('MCP tool result did not contain content');
      const textContent = result.content.find(isTextMcpContent);
      if (!textContent) throw new Error('MCP tool result did not contain text');
      expect(JSON.parse(textContent.text)).toMatchObject({
        source: 'Order Lookup',
        status: 200,
        data: { status: 'shipped' },
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

function isTextMcpContent(
  item: unknown,
): item is { type: 'text'; text: string } {
  return (
    Boolean(item) &&
    typeof item === 'object' &&
    'type' in item &&
    item.type === 'text' &&
    'text' in item &&
    typeof item.text === 'string'
  );
}
