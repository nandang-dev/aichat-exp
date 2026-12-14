import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantApiKeyGuard } from './tenant-api-key.guard';
import { TenantApiKeyService } from './tenant-api-key.service';

describe('TenantApiKeyGuard', () => {
  it('authenticates the key against the appId in the request and required scope', () => {
    const apiKeys = { authenticate: jest.fn().mockReturnValue(true) };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue('mcp') };
    const request = {
      params: { appId: 'tenant-a' },
      query: {},
      body: {},
      header: jest.fn().mockReturnValue('Bearer tenant-key'),
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => ({}),
      getClass: () => ({}),
    };
    const guard = new TenantApiKeyGuard(
      reflector as unknown as Reflector,
      apiKeys as unknown as TenantApiKeyService,
    );

    expect(guard.canActivate(context as unknown as ExecutionContext)).toBe(
      true,
    );
    expect(apiKeys.authenticate).toHaveBeenCalledWith(
      'tenant-a',
      'tenant-key',
      'mcp',
    );
  });
});
