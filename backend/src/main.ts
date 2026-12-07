import { existsSync } from 'fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { join } from 'path';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Load backend/.env with Node's built-in loader (Node >= 20.12); no dotenv dependency.
// Variables already set in the shell/container take precedence.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useStaticAssets(join(process.cwd(), 'public'));
  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
