import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type ApiKeyScope = 'mcp' | 'manage';

export type TenantApiKeyMetadata = {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  createdAt: string;
  lastUsedAt: string | null;
};

type StoredApiKey = TenantApiKeyMetadata & {
  hash: string;
  revokedAt: string | null;
};

@Injectable()
export class TenantApiKeyService {
  private readonly keysDir = path.join(
    path.resolve(process.env.DATA_DIR || 'data'),
    'api-keys',
  );

  create(
    appId: string,
    name: string,
    scopes: ApiKeyScope[] = ['mcp'],
  ): TenantApiKeyMetadata & { key: string } {
    this.validateAppId(appId);
    if (!name?.trim())
      throw new BadRequestException('API key name is required');
    if (!Array.isArray(scopes))
      throw new BadRequestException('API key scopes must be an array');
    const allowedScopes = [...new Set(scopes)];
    if (
      !allowedScopes.length ||
      allowedScopes.some((scope) => !['mcp', 'manage'].includes(scope))
    ) {
      throw new BadRequestException('API key scopes must be mcp and/or manage');
    }
    if (allowedScopes.includes('manage') && !allowedScopes.includes('mcp')) {
      allowedScopes.push('mcp');
    }

    const key = `bga_${crypto.randomBytes(32).toString('base64url')}`;
    const now = new Date().toISOString();
    const record: StoredApiKey = {
      id: crypto.randomUUID(),
      name: name.trim(),
      prefix: key.slice(0, 12),
      hash: hashKey(key),
      scopes: allowedScopes,
      createdAt: now,
      lastUsedAt: null,
      revokedAt: null,
    };
    const records = this.read(appId);
    records.push(record);
    this.write(appId, records);
    return { ...this.toMetadata(record), key };
  }

  list(appId: string): TenantApiKeyMetadata[] {
    this.validateAppId(appId);
    return this.read(appId)
      .filter((record) => !record.revokedAt)
      .map((record) => this.toMetadata(record));
  }

  revoke(appId: string, id: string): void {
    this.validateAppId(appId);
    const records = this.read(appId);
    const record = records.find((item) => item.id === id && !item.revokedAt);
    if (!record) throw new BadRequestException('Active API key not found');
    record.revokedAt = new Date().toISOString();
    this.write(appId, records);
  }

  authenticate(
    appId: string,
    key: string,
    requiredScope: ApiKeyScope,
  ): boolean {
    this.validateAppId(appId);
    if (!/^bga_[A-Za-z0-9_-]{43}$/.test(key || '')) return false;
    const digest = Buffer.from(hashKey(key), 'hex');
    const records = this.read(appId);
    const record = records.find((item) => {
      const saved = Buffer.from(item.hash, 'hex');
      return (
        !item.revokedAt &&
        saved.length === digest.length &&
        crypto.timingSafeEqual(saved, digest)
      );
    });
    if (!record || !record.scopes.includes(requiredScope)) return false;
    const lastUsed = record.lastUsedAt ? Date.parse(record.lastUsedAt) : 0;
    if (!Number.isFinite(lastUsed) || Date.now() - lastUsed >= 60_000) {
      record.lastUsedAt = new Date().toISOString();
      this.write(appId, records);
    }
    return true;
  }

  verifyAdminToken(token: string | undefined): boolean {
    const configured = process.env.API_KEY_ADMIN_TOKEN;
    if (!configured) {
      throw new ServiceUnavailableException(
        'API_KEY_ADMIN_TOKEN is not configured',
      );
    }
    if (configured.length < 32) {
      throw new ServiceUnavailableException(
        'API_KEY_ADMIN_TOKEN must be at least 32 characters',
      );
    }
    if (!token) return false;
    const supplied = Buffer.from(hashKey(token), 'hex');
    const expected = Buffer.from(hashKey(configured), 'hex');
    return crypto.timingSafeEqual(supplied, expected);
  }

  private validateAppId(appId: string): void {
    if (!/^[a-zA-Z0-9_-]+$/.test(appId || '')) {
      throw new BadRequestException('Invalid appId');
    }
  }

  private filePath(appId: string): string {
    return path.join(this.keysDir, `${appId}.json`);
  }

  private read(appId: string): StoredApiKey[] {
    const file = this.filePath(appId);
    if (!fs.existsSync(file)) return [];
    try {
      const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(value)) throw new Error('Expected array');
      return value as StoredApiKey[];
    } catch {
      throw new ServiceUnavailableException('Tenant API key store is invalid');
    }
  }

  private write(appId: string, records: StoredApiKey[]): void {
    fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    const file = this.filePath(appId);
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(records, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  private toMetadata(record: StoredApiKey): TenantApiKeyMetadata {
    const { id, name, prefix, scopes, createdAt, lastUsedAt } = record;
    return { id, name, prefix, scopes, createdAt, lastUsedAt };
  }
}

function hashKey(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}
