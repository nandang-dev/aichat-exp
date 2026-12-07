/**
 * Applies sql/*.sql (in file-name order) to DATABASE_URL.
 * Usage: npm run db:setup   (reads backend/.env if present)
 * The SQL files are idempotent, so running this again is safe.
 */
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

async function main(): Promise<void> {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (add it to backend/.env or the environment).');
  }

  const sqlDir = join(__dirname, '..', 'sql');
  const files = readdirSync(sqlDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  await ensureDatabase(connectionString);

  const client = new Client({ connectionString });
  await client.connect();

  try {
    for (const file of files) {
      process.stdout.write(`Applying ${file} ... `);
      await client.query(readFileSync(join(sqlDir, file), 'utf8'));
      process.stdout.write('done\n');
    }

    const { rows } = await client.query<{ extversion: string }>(
      `SELECT extversion FROM pg_extension WHERE extname = 'vector'`,
    );
    console.log(`pgvector ${rows[0]?.extversion ?? 'missing'}; schema is ready.`);
  } finally {
    await client.end();
  }
}

/**
 * Creates the database named in DATABASE_URL when it does not exist yet
 * (Postgres error 3D000), by connecting to the server's "postgres" maintenance database.
 */
async function ensureDatabase(connectionString: string): Promise<void> {
  const probe = new Client({ connectionString });
  try {
    await probe.connect();
    return;
  } catch (error: unknown) {
    if ((error as { code?: string }).code !== '3D000') {
      throw error;
    }
  } finally {
    await probe.end().catch(() => undefined);
  }

  const url = new URL(connectionString);
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ''));
  url.pathname = '/postgres';

  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    // Identifiers cannot be bound as parameters; quote and escape it instead.
    await admin.query(`CREATE DATABASE "${databaseName.replace(/"/g, '""')}"`);
    console.log(`Created database ${databaseName}`);
  } finally {
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
