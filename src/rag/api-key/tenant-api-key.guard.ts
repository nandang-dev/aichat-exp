import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiKeyScope, TenantApiKeyService } from './tenant-api-key.service';

const API_KEY_SCOPE = 'tenant-api-key-scope';

export const RequireApiKeyScope = (scope: ApiKeyScope) =>
  SetMetadata(API_KEY_SCOPE, scope);

type AuthenticatedRequest = Request & {
  tenantApiKey?: { appId: string; scope: ApiKeyScope };
};

@Injectable()
export class TenantApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: TenantApiKeyService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const body: unknown = request.body;
    const bodyAppId =
      body &&
      typeof body === 'object' &&
      'appId' in body &&
      typeof body.appId === 'string'
        ? body.appId
        : '';
    const queryAppId =
      typeof request.query?.appId === 'string' ? request.query.appId : '';
    const routeAppId = request.params?.appId;
    const appId =
      (typeof routeAppId === 'string' ? routeAppId : '') ||
      queryAppId ||
      bodyAppId;
    const scope =
      this.reflector.getAllAndOverride<ApiKeyScope>(API_KEY_SCOPE, [
        context.getHandler(),
        context.getClass(),
      ]) || 'mcp';
    const authorization = request.header('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!appId || !match)
      throw new UnauthorizedException('A tenant API key is required');
    if (!this.apiKeys.authenticate(appId, match[1], scope)) {
      throw new ForbiddenException(
        'The tenant API key is invalid, revoked, or lacks the required scope',
      );
    }
    request.tenantApiKey = { appId, scope };
    return true;
  }
}

@Injectable()
export class TenantApiKeyAdminGuard implements CanActivate {
  constructor(private readonly apiKeys: TenantApiKeyService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const authorization = request.header('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!this.apiKeys.verifyAdminToken(match?.[1])) {
      throw new UnauthorizedException(
        'A valid API key administrator token is required',
      );
    }
    return true;
  }
}
