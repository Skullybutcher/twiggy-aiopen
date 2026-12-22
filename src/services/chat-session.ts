import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { chatMessages, chatSessions } from '@/db/schema';
import { decideApproval } from '@/domain/approval';
import type { ApprovalDecision, ApprovalInput } from '@/domain/approval';
import { normalizeAllergens, tightenEtaLimit } from '@/domain/guardrails';

export type ChatSession = typeof chatSessions.$inferSelect;
const recentMessageLimit = 30;
const dbInt = z.number().int().min(0).max(2147483647);
const clearedPreview = {
  pendingConfirmationId: null,
  pendingTotal: null,
  pendingRequiresHighValueAck: false,
  highValuePrompted: false,
};

export class NotFoundError extends Error {
  constructor() {
    super('Chat session not found');
  }
}

function ownedSession(userId: string, sessionId: string) {
  if (!z.uuid().safeParse(sessionId).success) throw new NotFoundError();
  return and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId));
}

async function loadSession(userId: string, sessionId: string): Promise<ChatSession> {
  const [session] = await getDb().select().from(chatSessions).where(ownedSession(userId, sessionId));
  if (!session) throw new NotFoundError();
  return session;
}

export async function getOrCreateChatSession(userId: string, sessionId?: string) {
  const db = getDb();
  if (sessionId === undefined) {
    const [session] = await db.insert(chatSessions).values({ userId }).returning();
    return { ...session, messages: [] };
  }
  const session = await loadSession(userId, sessionId);
  const messages = await db.select().from(chatMessages).where(eq(chatMessages.sessionId, session.id))
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id)).limit(recentMessageLimit);
  return { ...session, messages: messages.reverse() };
}

const messageInput = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  trace: z.unknown().optional(),
});
const publicTraceEntry = z.object({
  tool: z.enum([
    'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
    'preview_order', 'place_order', 'track_order', 'cancel_order',
  ]),
  outcome: z.enum(['ok', 'blocked', 'error']),
  durationMs: z.number().min(0).max(2147483647).transform(Math.round),
  resultCount: dbInt.optional(),
});

function sanitizeTrace(trace: unknown) {
  if (!Array.isArray(trace)) return null;
  // Persist bounded metadata only. Arguments, results, error text and headers are discarded.
  const entries = (trace as unknown[]).slice(0, 6).flatMap((entry) => {
    const parsed = publicTraceEntry.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return entries.length ? entries : null;
}

/** Pass the ID of a session already loaded for the authenticated user. */
export async function appendChatMessage(sessionId: string, input: z.input<typeof messageInput>) {
  const id = z.uuid().parse(sessionId);
  const { role, content, trace } = messageInput.parse(input);
  const db = getDb();
  const [[message]] = await db.batch([
    db.insert(chatMessages).values({ sessionId: id, role, content, traceJson: sanitizeTrace(trace) }).returning(),
    db.update(chatSessions).set({ updatedAt: sql`greatest(${chatSessions.updatedAt}, now())` }).where(eq(chatSessions.id, id)),
  ]);
  return message;
}

const constraintInput = z.strictObject({
  excludedAllergens: z.array(z.string().trim().min(1)).optional(),
  maxEtaMinutes: dbInt.min(1).nullish(),
});

export async function mergeSessionConstraints(userId: string, sessionId: string, input: z.input<typeof constraintInput>) {
  const incoming = constraintInput.parse(input);
  const db = getDb();
  const scope = ownedSession(userId, sessionId);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await loadSession(userId, sessionId);
    const excludedAllergens = normalizeAllergens([...current.excludedAllergens, ...(incoming.excludedAllergens ?? [])]);
    const maxEtaMinutes = tightenEtaLimit(current.maxEtaMinutes, incoming.maxEtaMinutes);
    if (maxEtaMinutes === current.maxEtaMinutes &&
      excludedAllergens.length === current.excludedAllergens.length &&
      excludedAllergens.every((allergen, index) => allergen === current.excludedAllergens[index])) return current;

    // Compare the inputs to this merge so simultaneous turns cannot drop a restriction.
    // A preview made before these restrictions changed needs fresh approval.
    const [updated] = await db.update(chatSessions)
      .set({ excludedAllergens, maxEtaMinutes, ...clearedPreview, updatedAt: sql`now()` })
      .where(and(scope, eq(chatSessions.excludedAllergens, current.excludedAllergens),
        sql`${chatSessions.maxEtaMinutes} IS NOT DISTINCT FROM ${current.maxEtaMinutes}::integer`))
      .returning();
    if (updated) return updated;
  }
  throw new Error('Chat constraints changed concurrently. Retry the request.');
}

const pendingInput = z.strictObject({
  confirmationId: z.uuid(),
  total: dbInt,
  requiresHighValueAck: z.boolean(),
});

/** Record a preview produced by the order service for this user. */
export async function setPendingConfirmation(userId: string, sessionId: string, input: z.input<typeof pendingInput>) {
  const { confirmationId, total, requiresHighValueAck } = pendingInput.parse(input);
  const [session] = await getDb().update(chatSessions).set({
    pendingConfirmationId: confirmationId, pendingTotal: total, pendingRequiresHighValueAck: requiresHighValueAck,
    highValuePrompted: false, updatedAt: sql`now()`,
  }).where(ownedSession(userId, sessionId)).returning();
  if (!session) throw new NotFoundError();
  return session;
}

export async function clearPendingConfirmation(userId: string, sessionId: string) {
  const [session] = await getDb().update(chatSessions).set({ ...clearedPreview, updatedAt: sql`now()` })
    .where(ownedSession(userId, sessionId)).returning();
  if (!session) throw new NotFoundError();
  return session;
}

/** Evaluate a user turn against the session snapshot loaded for that turn. */
export async function evaluateApprovalGate(session: ChatSession, input: ApprovalInput): Promise<ApprovalDecision> {
  const decision = decideApproval(session, input);
  if (decision.action === 'none') return decision;

  const currentPreview = and(
    ownedSession(session.userId, session.id),
    sql`${chatSessions.pendingConfirmationId} IS NOT DISTINCT FROM ${session.pendingConfirmationId}::uuid`,
    sql`${chatSessions.pendingTotal} IS NOT DISTINCT FROM ${session.pendingTotal}::integer`,
    eq(chatSessions.pendingRequiresHighValueAck, session.pendingRequiresHighValueAck),
    eq(chatSessions.highValuePrompted, session.highValuePrompted),
  );
  const db = getDb();
  if (decision.action === 'ask_high_value_confirm') {
    // A concurrent approval on this same snapshot cannot count as a second turn.
    const [prompted] = await db.update(chatSessions).set({ highValuePrompted: true, updatedAt: sql`now()` })
      .where(currentPreview).returning({ id: chatSessions.id });
    return prompted ? decision : { action: 'none' };
  }
  const [current] = await db.select({ id: chatSessions.id }).from(chatSessions).where(currentPreview);
  return current ? decision : { action: 'none' };
}
