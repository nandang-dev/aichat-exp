import { Injectable, Logger } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ApiSourceService } from '../api-source/api-source.service';
import type { ApiParameter, ApiSource } from '../api-source/api-source.service';
import * as z from 'zod/v4';

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type InProcessMcpClient = {
  client: Client;
  close: () => Promise<void>;
};

@Injectable()
export class ApiSourceMcpService {
  private readonly logger = new Logger(ApiSourceMcpService.name);

  constructor(private readonly apiSources: ApiSourceService) {}

  listTools(appId: string): McpToolDefinition[] {
    return this.apiSources
      .list(appId)
      .filter((source) => source.enabled)
      .map((source) => this.toToolDefinition(source));
  }

  createServer(appId: string): McpServer {
    const server = new McpServer(
      { name: 'rag-api-sources', version: '1.0.0' },
      { capabilities: { tools: {} } },
    );

    for (const source of this.apiSources
      .list(appId)
      .filter((item) => item.enabled)) {
      const name = this.toolName(source);
      const inputSchema = this.toZodSchema(source.parameters);
      server.registerTool(
        name,
        {
          title: source.name,
          description: source.description,
          inputSchema,
        },
        async (args) => {
          try {
            const result = await this.apiSources.call(
              appId,
              source.id,
              args as Record<string, unknown>,
            );
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    source: result.source.name,
                    url: result.url,
                    status: result.status,
                    data: result.data,
                  }),
                },
              ],
            };
          } catch (error) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    source: source.name,
                    url: '',
                    status: 0,
                    data: {
                      error:
                        error instanceof Error ? error.message : String(error),
                    },
                  }),
                },
              ],
            };
          }
        },
      );
    }

    return server;
  }

  async connectInProcess(appId: string): Promise<InProcessMcpClient> {
    const server = this.createServer(appId);
    const client = new Client({ name: 'rag-chat', version: '1.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      return {
        client,
        close: async () => {
          await client.close();
          await server.close();
        },
      };
    } catch (error) {
      const cleanupResults = await Promise.allSettled([
        client.close(),
        server.close(),
      ]);
      for (const result of cleanupResults) {
        if (result.status === 'rejected') {
          this.logger.error(
            `Failed to close an in-process MCP connection: ${
              result.reason instanceof Error
                ? result.reason.message
                : String(result.reason)
            }`,
          );
        }
      }
      throw error;
    }
  }

  private toToolDefinition(source: ApiSource): McpToolDefinition {
    return {
      name: this.toolName(source),
      description: `${source.name}: ${source.description}`,
      inputSchema: {
        type: 'object',
        properties: Object.fromEntries(
          source.parameters.map((parameter) => [
            parameter.name,
            {
              type: 'string',
              maxLength: 2048,
              description: parameter.example
                ? `${parameter.description} (example: ${parameter.example})`
                : parameter.description,
            },
          ]),
        ),
        required: source.parameters
          .filter((parameter) => parameter.required)
          .map((parameter) => parameter.name),
        additionalProperties: false,
      },
    };
  }

  private toZodSchema(parameters: ApiParameter[]) {
    const shape = Object.fromEntries(
      parameters.map((parameter) => {
        const description = parameter.example
          ? `${parameter.description} (example: ${parameter.example})`
          : parameter.description;
        const value = z.string().max(2048).describe(description);
        return [parameter.name, parameter.required ? value : value.optional()];
      }),
    );
    return z.object(shape).strict();
  }

  private toolName(source: ApiSource): string {
    const slug =
      source.name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || 'source';
    return `api_${slug}_${source.id.slice(0, 8).replace(/-/g, '_')}`;
  }
}
