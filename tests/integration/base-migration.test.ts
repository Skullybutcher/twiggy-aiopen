import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import * as schema from '@/db/schema';

it('applies 0000 through 0002 twice on temporary tables matching the current schema, then rolls back', async () => {
  const client = neon(process.env.DATABASE_URL!);
  const files = ['0000_base_schema.sql', '0001_user_taste_profile.sql', '0002_shared_group_cart.sql'];
  const statements = files.flatMap(file => readFileSync(`src/db/migrations/${file}`, 'utf8')
    .replace(/--[^\n]*/g, '').split(';').map(statement => statement.trim())
    .filter(statement => statement && !/^(BEGIN|COMMIT)$/i.test(statement)));
  const tables = Object.values(schema).filter(value => is(value, PgTable)).map(getTableConfig);
  const expected = tables.flatMap(table => table.columns.map(column => ({ table: table.name, column: column.name })));
  const json = JSON.stringify(expected).replace(/'/g, "''");
  // pg_temp shadows every app table. All DDL is rolled back, including the
  // final forced exception. No persistent schema or catalogue rows are changed.
  await expect(client.transaction([
    client.query("SELECT set_config('search_path', 'pg_temp', true)"),
    ...[...statements, ...statements].map(statement => client.query(statement)),
    client.query(`DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset('${json}'::jsonb) AS wanted("table" text, "column" text)
        WHERE NOT EXISTS (
          SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
          WHERE c.relnamespace=pg_my_temp_schema() AND c.relname=wanted."table"
            AND a.attname=wanted."column" AND a.attnum>0 AND NOT a.attisdropped
        )
      ) THEN RAISE EXCEPTION 'Migration column mismatch'; END IF;
      RAISE EXCEPTION 'MIGRATION_VERIFIED_ROLLBACK';
    END $$`),
  ])).rejects.toThrow('MIGRATION_VERIFIED_ROLLBACK');
}, 60000);
