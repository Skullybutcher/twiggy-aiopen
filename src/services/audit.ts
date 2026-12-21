import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { auditLog } from '@/db/schema';

// Callers supply identifiers and status codes from trusted application code.
const code = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/i);
const auditEntry = z.object({
  userId: z.uuid(),
  tokenId: z.uuid().nullish(),
  tool: code,
  outcome: code,
  reasonCode: code.nullish(),
  durationMs: z.number().min(0).max(2147483647).transform(Math.round),
});

export async function logToolCall(input: z.input<typeof auditEntry>): Promise<void> {
  const entry = auditEntry.safeParse(input);
  if (!entry.success) return;
  try {
    // Zod strips unknown fields, so neither arguments nor results reach the audit table.
    await getDb().insert(auditLog).values(entry.data);
  } catch {
    // Audit insert failures must not fail the tool call or expose database errors.
  }
}

export async function listAuditLogs(userId: string, limit = 25) {
  return getDb().select().from(auditLog)
    .where(eq(auditLog.userId, userId))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(limit);
}
