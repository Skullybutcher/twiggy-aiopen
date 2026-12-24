import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import * as schema from './schema';

neonConfig.poolQueryViaFetch = true;

function createDb(url: string) {
  return drizzle({ client: neon(url), schema });
}

type Database = { url: string; db: ReturnType<typeof createDb> };
const local = globalThis as typeof globalThis & { twiggyDatabase?: Database };
let connection: Database | undefined;

export function getDb(): ReturnType<typeof createDb> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const existing = process.env.NODE_ENV === 'production' ? connection : local.twiggyDatabase;
  if (existing?.url === url) return existing.db;
  connection = { url, db: createDb(url) };
  if (process.env.NODE_ENV !== 'production') local.twiggyDatabase = connection;
  return connection.db;
}
