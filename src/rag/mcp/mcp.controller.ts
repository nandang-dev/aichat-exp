import {
  All,
  Controller,
  Logger,
  Param,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  RequireApiKeyScope,
  TenantApiKeyGuard,
} from '../api-key/tenant-api-key.guard';
import { ApiSourceMcpService } from './api-source-mcp.service';

@Controller('mcp')
@UseGuards(TenantApiKeyGuard)
@RequireApiKeyScope('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(private readonly apiSourceMcp: ApiSourceMcpService) {}

  @All(':appId')
  async handle(
    @Param('appId') appId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const server = this.apiSourceMcp.createServer(appId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      void transport.close().finally(() => server.close());
    };

    response.once('finish', cleanup);
    response.once('close', cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      cleanup();
      this.logger.error(
        `MCP request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!response.headersSent) {
        response.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'MCP request failed',
          },
          id: null,
        });
      }
    }
  }
}
