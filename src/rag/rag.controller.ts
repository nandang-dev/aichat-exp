import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { RagService } from './rag.service';
import { ApiSourceService } from './api-source/api-source.service';
import type { ApiSourceInput } from './api-source/api-source.service';
import { TenantApiKeyGuard, RequireApiKeyScope } from './api-key/tenant-api-key.guard';
import { ApiSourceMcpService } from './mcp/api-source-mcp.service';

@Controller('rag')
export class RagController {
  constructor(
    private readonly ragService: RagService,
    private readonly apiSourceService: ApiSourceService,
    private readonly apiSourceMcp: ApiSourceMcpService,
  ) { }

  @Get('api-sources')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  listApiSources(@Query('appId') appId: string) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceService.list(appId);
  }

  @Post('api-sources')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  createApiSource(@Query('appId') appId: string, @Body() body: ApiSourceInput) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceService.create(appId, body);
  }

  @Get('api-sources/:id')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  getApiSource(@Query('appId') appId: string, @Param('id') id: string) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceService.get(appId, id);
  }

  @Put('api-sources/:id')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  updateApiSource(
    @Query('appId') appId: string,
    @Param('id') id: string,
    @Body() body: ApiSourceInput,
  ) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceService.update(appId, id, body);
  }

  @Delete('api-sources/:id')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  deleteApiSource(@Query('appId') appId: string, @Param('id') id: string) {
    if (!appId) throw new BadRequestException('appId is required');
    this.apiSourceService.delete(appId, id);
    return { message: 'API source deleted' };
  }

  @Post('api-sources/:id/test')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('manage')
  testApiSource(
    @Query('appId') appId: string,
    @Param('id') id: string,
    @Body() body: { parameters?: Record<string, unknown> },
  ) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceService.call(appId, id, body.parameters || {});
  }

  @Get('mcp/tools')
  @UseGuards(TenantApiKeyGuard)
  @RequireApiKeyScope('mcp')
  listMcpTools(@Query('appId') appId: string) {
    if (!appId) throw new BadRequestException('appId is required');
    return this.apiSourceMcp.listTools(appId);
  }

  @Get('test')
  test() {
    return {
      message: 'RAG module working',
    };
  }

  @Get('apps')
  listApps() {
    return this.ragService.listApps();
  }

  @Get('documents')
  listDocuments(@Query('appId') appId: string) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    return this.ragService.listDocuments(appId);
  }

  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  upload(
    @UploadedFile() file: { originalname: string; buffer: Buffer },
    @Body('appId') appId: string,
  ) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    if (!file) {
      throw new BadRequestException('file is required');
    }

    return this.ragService.saveDocument(appId, file.originalname, file.buffer);
  }

  @Put('documents/:filename/replace')
  @UseInterceptors(FileInterceptor('file'))
  replaceDocument(
    @Param('filename') filename: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer },
    @Body('appId') appId: string,
  ) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    if (!file) {
      throw new BadRequestException('file is required');
    }

    return this.ragService.replaceDocument(appId, filename, file.buffer);
  }

  @Delete('documents/:filename')
  deleteDocument(
    @Param('filename') filename: string,
    @Query('appId') appId: string,
  ) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    return this.ragService.deleteDocument(appId, filename);
  }

  @Post('reindex')
  reindex(@Body('appId') appId: string) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    return this.ragService.buildIndex(appId);
  }

  @Post('chat')
  chat(@Body('appId') appId: string, @Body('question') question: string) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    return this.ragService.chat(appId, question);
  }

  @Get('chat/stream')
  async chatStream(
    @Query('appId') appId: string,
    @Query('question') question: string,
    @Res() res: Response,
  ) {
    if (!appId) {
      throw new BadRequestException('appId is required');
    }

    if (!question?.trim()) {
      throw new BadRequestException('question is required');
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    // Headers are already sent, so Nest's exception filter can no longer reply:
    // report failures (empty index, missing model, provider down) as an SSE event.
    try {
      await this.ragService.streamChat(appId, question, res);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      res.write(`data: ${JSON.stringify({ type: 'error', data: message })}\n\n`);
      res.end();
    }
  }
}