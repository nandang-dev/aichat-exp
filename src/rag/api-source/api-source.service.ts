import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type ApiParameter = {
  name: string;
  description: string;
  required: boolean;
  example?: string;
};

export type ApiSourceInput = {
  name: string;
  description: string;
  url: string;
  authType: 'none' | 'bearer' | 'api_key';
  credential?: string;
  authName?: string;
  authIn: 'header' | 'query';
  parameters: ApiParameter[];
  enabled: boolean;
};

export type ApiSource = Omit<ApiSourceInput, 'credential'> & {
  id: string;
  credentialSet: boolean;
};

export type ApiResult = {
  source: Pick<ApiSource, 'name'>;
  url: string;
  status: number;
  data: unknown;
};

@Injectable()
export class ApiSourceService {
  private readonly dataDir = path.resolve(process.env.DATA_DIR || 'data');
  private readonly sourcesDir = path.join(this.dataDir, 'api-sources');

  constructor() {
    fs.mkdirSync(this.sourcesDir, { recursive: true });
  }

  list(appId: string): ApiSource[] {
    this.validateAppId(appId);
    return this.readAll(appId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((source) => this.publicSource(source));
  }

  get(appId: string, id: string): ApiSource {
    const found = this.readAll(appId).find((item) => item.id === id);
    if (!found) throw new NotFoundException('API source not found');
    return this.publicSource(found);
  }

  create(appId: string, input: ApiSourceInput): ApiSource {
    this.validateAppId(appId);
    const source = this.normalize(appId, input);
    if (input.credential) source.credentialEncrypted = this.encrypt(input.credential);
    const all = this.readAll(appId);
    all.push(source);
    this.writeAll(appId, all);
    return this.publicSource(source);
  }

  update(appId: string, id: string, input: ApiSourceInput): ApiSource {
    this.validateAppId(appId);
    const all = this.readAll(appId);
    const index = all.findIndex((item) => item.id === id);
    if (index === -1) throw new NotFoundException('API source not found');

    const source = { ...this.normalize(appId, input), id };
    if (input.credential) {
      source.credentialEncrypted = this.encrypt(input.credential);
    } else {
      source.credentialEncrypted = all[index].credentialEncrypted;
    }
    all[index] = source;
    this.writeAll(appId, all);
    return this.publicSource(source);
  }

  delete(appId: string, id: string): void {
    const all = this.readAll(appId);
    if (!all.some((item) => item.id === id)) {
      throw new NotFoundException('API source not found');
    }
    this.writeAll(appId, all.filter((item) => item.id !== id));
  }

  async call(appId: string, id: string, parameters: Record<string, unknown>): Promise<ApiResult> {
    const source = this.readAll(appId).find((item) => item.id === id);
    if (!source) throw new NotFoundException('API source not found');
    if (!source.enabled) throw new BadRequestException('API source is disabled');

    const credential = source.credentialEncrypted ? this.decrypt(source.credentialEncrypted) : undefined;
    const url = this.buildUrl(source, parameters);
    const headers: Record<string, string> = { Accept: 'application/json' };

    if (source.authType === 'bearer' && credential) {
      if (source.authIn === 'header') headers.Authorization = `Bearer ${credential}`;
    }
    if (source.authType === 'api_key' && credential) {
      const authName = source.authName || 'X-API-Key';
      if (source.authIn === 'header') headers[authName] = credential;
    }

    let response: globalThis.Response;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        response = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new ServiceUnavailableException(`API source "${source.name}" could not be reached: ${detail}`);
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(
        `API source "${source.name}" returned HTTP ${response.status}`,
      );
    }

    const text = await response.text();
    if (text.length > 1_000_000) {
      throw new ServiceUnavailableException(`API source "${source.name}" returned a response larger than 1 MB`);
    }

    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }

    return { source: this.publicSource(source), url: this.safeUrlForSource(url.toString(), source), status: response.status, data };
  }

  private normalize(appId: string, input: ApiSourceInput): StoredApiSource {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('API source payload must be an object');
    }
    if (typeof input.name !== 'string' || typeof input.description !== 'string' ||
        !input.name.trim() || !input.description.trim()) {
      throw new BadRequestException('name and description are required');
    }
    this.validateUrl(input.url);
    if (!['none', 'bearer', 'api_key'].includes(input.authType)) {
      throw new BadRequestException('Invalid authType');
    }
    if (!['header', 'query'].includes(input.authIn)) {
      throw new BadRequestException('Invalid authIn');
    }
    if (input.authName !== undefined && typeof input.authName !== 'string') {
      throw new BadRequestException('authName must be a string');
    }
    if (input.authType === 'api_key' && input.authName &&
        !/^[a-zA-Z0-9_-]+$/.test(input.authName)) {
      throw new BadRequestException('API key header/query name may only contain letters, numbers, dash, and underscore');
    }
    if (input.credential !== undefined && typeof input.credential !== 'string') {
      throw new BadRequestException('credential must be a string');
    }
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
      throw new BadRequestException('enabled must be a boolean');
    }

    if (!Array.isArray(input.parameters)) {
      throw new BadRequestException('parameters must be an array');
    }
    if (input.parameters.length > 50) {
      throw new BadRequestException('A maximum of 50 API parameters is supported');
    }
    const parameters = input.parameters.map((parameter) => {
      if (!parameter || typeof parameter !== 'object') {
        throw new BadRequestException('Each API parameter must be an object');
      }
      return {
        name: String(parameter.name || '').trim(),
        description: String(parameter.description || '').trim(),
        required: Boolean(parameter.required),
        example: parameter.example ? String(parameter.example).trim() : undefined,
      };
    });

    for (const parameter of parameters) {
      if (!/^[a-zA-Z0-9_-]+$/.test(parameter.name)) {
        throw new BadRequestException(`Invalid parameter name "${parameter.name}"`);
      }
      if (!parameter.description) {
        throw new BadRequestException(`Description is required for parameter "${parameter.name}"`);
      }
    }
    if (new Set(parameters.map((parameter) => parameter.name)).size !== parameters.length) {
      throw new BadRequestException('API parameter names must be unique');
    }

    if (input.authType !== 'none' && !input.authName && input.authType === 'api_key') {
      input.authName = 'X-API-Key';
    }

    return {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      description: input.description.trim(),
      url: input.url.trim(),
      authType: input.authType,
      authName: input.authName?.trim() || undefined,
      authIn: input.authIn,
      parameters,
      enabled: input.enabled !== false,
    };
  }

  private buildUrl(source: StoredApiSource, parameters: Record<string, unknown>): URL {
    let rawUrl = source.url;
    for (const parameter of source.parameters) {
      const value = parameters[parameter.name];
      if (parameter.required && (value === undefined || value === null || value === '')) {
        throw new BadRequestException(`Parameter "${parameter.name}" is required for "${source.name}"`);
      }
      if (value !== undefined && value !== null) {
        rawUrl = rawUrl.replaceAll(
          `{${parameter.name}}`,
          encodeURIComponent(parameterValue(value, parameter.name)),
        );
      }
    }

    const url = new URL(rawUrl);
    if (rawUrl.includes(`{`) || rawUrl.includes(`}`)) {
      throw new BadRequestException(`Missing URL parameter for "${source.name}"`);
    }

    for (const parameter of source.parameters) {
      const value = parameters[parameter.name];
      if (value !== undefined && value !== null && !source.url.includes(`{${parameter.name}}`)) {
        url.searchParams.set(parameter.name, parameterValue(value, parameter.name));
      }
    }

    if (source.authType === 'bearer' && source.authIn === 'query') {
      throw new BadRequestException('Bearer authentication must be sent in a header');
    }
    if (source.authType === 'api_key' && source.authIn === 'query') {
      const credential = source.credentialEncrypted ? this.decrypt(source.credentialEncrypted) : undefined;
      if (credential) url.searchParams.set(source.authName || 'api_key', credential);
    }

    this.validateUrl(url.toString());
    return url;
  }

  private safeUrlForSource(url: string, source: StoredApiSource): string {
    const parsed = new URL(url);
    if (source.authType === 'api_key' && source.authIn === 'query') {
      const credential = source.credentialEncrypted ? this.decrypt(source.credentialEncrypted) : undefined;
      if (credential) parsed.searchParams.set(source.authName || 'api_key', '***');
    }
    if (source.authType === 'bearer' && source.authIn === 'query') {
      parsed.searchParams.set('authorization', '***');
    }
    return parsed.toString();
  }

  private validateUrl(rawUrl: string): void {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BadRequestException('A valid HTTP or HTTPS URL is required');
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new BadRequestException('Only HTTP and HTTPS URLs are allowed');
    }
  }

  private validateAppId(appId: string): void {
    if (!/^[a-zA-Z0-9-_]+$/.test(appId || '')) {
      throw new BadRequestException('Invalid appId');
    }
  }

  private filePath(appId: string): string {
    return path.join(this.sourcesDir, `${appId}.json`);
  }

  private readAll(appId: string): StoredApiSource[] {
    const file = this.filePath(appId);
    if (!fs.existsSync(file)) return [];
    try {
      const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(data) || !data.every(isStoredApiSource)) {
        throw new Error('Stored sources do not match the expected schema');
      }
      return data;
    } catch {
      throw new ServiceUnavailableException('API source configuration is invalid');
    }
  }

  private writeAll(appId: string, sources: StoredApiSource[]): void {
    fs.mkdirSync(this.sourcesDir, { recursive: true });
    fs.writeFileSync(this.filePath(appId), JSON.stringify(sources, null, 2), { mode: 0o600 });
  }

  private publicSource(source: StoredApiSource): ApiSource {
    const { credentialEncrypted, ...publicSource } = source;
    return { ...publicSource, credentialSet: Boolean(credentialEncrypted) };
  }

  private encrypt(value: string): string {
    const key = this.getEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
  }

  private decrypt(value: string): string {
    const [ivValue, tagValue, encryptedValue] = value.split('.');
    if (!ivValue || !tagValue || !encryptedValue) throw new ServiceUnavailableException('Invalid stored credential');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.getEncryptionKey(), Buffer.from(ivValue, 'base64'));
    decipher.setAuthTag(Buffer.from(tagValue, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(encryptedValue, 'base64')), decipher.final()]).toString('utf8');
  }

  private getEncryptionKey(): Buffer {
    const configured = process.env.API_SOURCE_ENCRYPTION_KEY;
    if (!configured) {
      throw new BadRequestException(
        'API_SOURCE_ENCRYPTION_KEY is required before storing credentials',
      );
    }
    return crypto.createHash('sha256').update(configured).digest();
  }
}

type StoredApiSource = Omit<ApiSourceInput, 'credential'> & {
  id: string;
  credentialEncrypted?: string;
};

function parameterValue(value: unknown, name: string): string {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new BadRequestException(`Parameter "${name}" must be a string, number, or boolean`);
  }
  return String(value);
}

function isStoredApiSource(value: unknown): value is StoredApiSource {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'name' in value &&
    typeof value.name === 'string' &&
    'description' in value &&
    typeof value.description === 'string' &&
    'url' in value &&
    typeof value.url === 'string' &&
    'authType' in value &&
    ['none', 'bearer', 'api_key'].includes(String(value.authType)) &&
    'authIn' in value &&
    ['header', 'query'].includes(String(value.authIn)) &&
    'parameters' in value &&
    Array.isArray(value.parameters) &&
    'enabled' in value &&
    typeof value.enabled === 'boolean'
  );
}
