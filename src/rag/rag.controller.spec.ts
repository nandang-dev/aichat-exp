import { Test, TestingModule } from '@nestjs/testing';
import { RagController } from './rag.controller';
import { RagService } from './rag.service';
import { ApiSourceService } from './api-source/api-source.service';
import { ApiSourceMcpService } from './mcp/api-source-mcp.service';
import { TenantApiKeyGuard } from './api-key/tenant-api-key.guard';
import { TenantApiKeyService } from './api-key/tenant-api-key.service';

describe('RagController', () => {
  let controller: RagController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [RagController],
      providers: [
        {
          provide: RagService,
          useValue: {
            buildIndex: jest.fn(),
            chat: jest.fn(),
          },
        },
        {
          provide: ApiSourceService,
          useValue: {
            list: jest.fn(),
            get: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
            call: jest.fn(),
          },
        },
        {
          provide: ApiSourceMcpService,
          useValue: { listTools: jest.fn().mockReturnValue([]) },
        },
        { provide: TenantApiKeyGuard, useValue: { canActivate: jest.fn(() => true) } },
        { provide: TenantApiKeyService, useValue: { authenticate: jest.fn(() => true) } },
      ],
    }).compile();

    controller = module.get<RagController>(RagController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /rag/test handler returns expected payload', () => {
    expect(controller.test()).toEqual({ message: 'RAG module working' });
  });
});

