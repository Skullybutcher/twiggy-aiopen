import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { neon } from '@neondatabase/serverless';

export default async function setup() {
  if (!process.env.DATABASE_URL) {
    const file = ['.env.local', '.env'].find(existsSync);
    if (file) loadEnvFile(file);
  }
  const url = process.env.DATABASE_URL;
  if (url) await neon(url)`select 1`;
}
