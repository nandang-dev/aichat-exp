import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ApiSourceService } from './api-source.service';

describe('ApiSourceService', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-api-source-'));
    process.env.DATA_DIR = dataDir;
    process.env.API_SOURCE_ENCRYPTION_KEY = 'test-encryption-key';
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('sends an API key in a custom header', async () => {
    const service = new ApiSourceService();
    const source = service.create('demo', {
      name: 'Orders',
      description: 'Returns order data',
      url: 'https://api.example.com/orders',
      authType: 'api_key',
      credential: 'secret-key',
      authName: 'x-api-key',
      authIn: 'header',
      parameters: [],
      enabled: true,
    });

    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as typeof fetch;

    await service.call('demo', source.id, {});

    const [calledUrl, calledOptions] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe('https://api.example.com/orders');
    expect(calledOptions.method).toBe('GET');
    expect(calledOptions.headers['x-api-key']).toBe('secret-key');
  });
});
