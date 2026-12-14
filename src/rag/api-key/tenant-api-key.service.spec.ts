import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { TenantApiKeyService } from './tenant-api-key.service';

describe('TenantApiKeyService', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-tenant-keys-'));
    process.env.DATA_DIR = dataDir;
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('creates a one-time tenant key, stores only its hash, and enforces scope and tenant', () => {
    const service = new TenantApiKeyService();
    const created = service.create('tenant_a', 'MCP connection', ['mcp']);
    const file = fs.readFileSync(
      path.join(dataDir, 'api-keys', 'tenant_a.json'),
      'utf8',
    );

    expect(created.key).toMatch(/^bga_[A-Za-z0-9_-]{43}$/);
    expect(file).not.toContain(created.key);
    expect(file).not.toContain('"hash": "' + created.key + '"');
    expect(service.authenticate('tenant_a', created.key, 'mcp')).toBe(true);
    expect(service.authenticate('tenant_a', created.key, 'manage')).toBe(false);
    expect(service.authenticate('tenant_b', created.key, 'mcp')).toBe(false);
  });

  it('revokes an active key', () => {
    const service = new TenantApiKeyService();
    const created = service.create('tenant_a', 'MCP connection');

    service.revoke('tenant_a', created.id);

    expect(service.authenticate('tenant_a', created.key, 'mcp')).toBe(false);
    expect(service.list('tenant_a')).toEqual([]);
  });
});
