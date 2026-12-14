import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { TenantApiKeyAdminGuard } from './tenant-api-key.guard';
import { ApiKeyScope, TenantApiKeyService } from './tenant-api-key.service';

type CreateApiKeyBody = {
  name: string;
  scopes?: ApiKeyScope[];
};

@Controller('rag/admin/apps/:appId/api-keys')
@UseGuards(TenantApiKeyAdminGuard)
export class TenantApiKeyController {
  constructor(private readonly apiKeys: TenantApiKeyService) {}

  @Post()
  create(@Param('appId') appId: string, @Body() body: CreateApiKeyBody) {
    return this.apiKeys.create(appId, body.name, body.scopes || ['mcp']);
  }

  @Get()
  list(@Param('appId') appId: string) {
    return this.apiKeys.list(appId);
  }

  @Delete(':id')
  revoke(@Param('appId') appId: string, @Param('id') id: string) {
    this.apiKeys.revoke(appId, id);
    return { message: 'API key revoked' };
  }
}
