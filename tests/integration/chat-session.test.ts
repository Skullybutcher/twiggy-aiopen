import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { chatMessages, chatSessions, users } from '@/db/schema';
import { signup } from '@/services/auth';
import {
  appendChatMessage, clearPendingConfirmation, evaluateApprovalGate, getOrCreateChatSession,
  mergeSessionConstraints, NotFoundError, setPendingConfirmation,
} from '@/services/chat-session';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find(existsSync);
  if (path) loadEnvFile(path);
}

const emails = [`chat-${randomUUID()}@example.com`, `chat-${randomUUID()}@example.com`];
const timeout = 30000;
let ownerId: string;
let otherId: string;

describe('chat sessions with Neon', () => {
  beforeAll(async () => {
    ownerId = (await signup(emails[0], 'chat-session-test-password')).user.id;
    otherId = (await signup(emails[1], 'chat-session-test-password')).user.id;
  }, timeout);

  afterAll(async () => {
    const db = getDb();
    const ids = (await db.select({ id: users.id }).from(users).where(inArray(users.email, emails))).map(({ id }) => id);
    if (!ids.length) return;
    const sessions = (await db.select({ id: chatSessions.id }).from(chatSessions)
      .where(inArray(chatSessions.userId, ids))).map(({ id }) => id);
    await db.delete(users).where(inArray(users.id, ids));
    expect(await db.select().from(chatSessions).where(inArray(chatSessions.userId, ids))).toHaveLength(0);
    if (sessions.length) expect(await db.select().from(chatMessages).where(inArray(chatMessages.sessionId, sessions))).toHaveLength(0);
  }, timeout);

  it('persists ordered messages and only stores public trace metadata', async () => {
    const created = await getOrCreateChatSession(ownerId);
    expect(created).toMatchObject({ userId: ownerId, messages: [], excludedAllergens: [], maxEtaMinutes: null });
    await appendChatMessage(created.id, { role: 'user', content: 'Find dinner' });
    await appendChatMessage(created.id, {
      role: 'assistant', content: 'I found three restaurants.',
      trace: [{
        tool: 'search_restaurants', outcome: 'ok', durationMs: 32, resultCount: 3,
        authorization: 'private credential', args: { sessionToken: 'private token' },
        result: { descriptionRaw: 'private restaurant description' },
      }],
    });
    const reloaded = await getOrCreateChatSession(ownerId, created.id);
    expect(reloaded.messages).toMatchObject([
      { role: 'user', content: 'Find dinner', traceJson: null },
      { role: 'assistant', content: 'I found three restaurants.',
        traceJson: [{ tool: 'search_restaurants', outcome: 'ok', durationMs: 32, resultCount: 3 }] },
    ]);
    expect(reloaded.messages[1].traceJson).toEqual([
      { tool: 'search_restaurants', outcome: 'ok', durationMs: 32, resultCount: 3 },
    ]);
    expect(reloaded.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    expect((await getOrCreateChatSession(ownerId)).messages).toEqual([]);
  }, timeout);

  it('does not expose or mutate another user’s session', async () => {
    const other = await getOrCreateChatSession(otherId);
    await appendChatMessage(other.id, { role: 'user', content: 'Private chat' });
    await expect(getOrCreateChatSession(ownerId, other.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getOrCreateChatSession(ownerId, 'not-a-uuid')).rejects.toBeInstanceOf(NotFoundError);
    await expect(mergeSessionConstraints(ownerId, other.id, { excludedAllergens: ['dairy'] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(setPendingConfirmation(ownerId, other.id, { confirmationId: randomUUID(), total: 500, requiresHighValueAck: false }))
      .rejects.toBeInstanceOf(NotFoundError);
    await expect(clearPendingConfirmation(ownerId, other.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await getOrCreateChatSession(otherId, other.id)).toMatchObject({
      excludedAllergens: [], pendingConfirmationId: null, messages: [{ content: 'Private chat' }],
    });
  }, timeout);

  it('merges constraints without loosening them or losing concurrent updates', async () => {
    const { id } = await getOrCreateChatSession(ownerId);
    await mergeSessionConstraints(ownerId, id, { excludedAllergens: [' Groundnuts '], maxEtaMinutes: 30 });
    await Promise.all([
      mergeSessionConstraints(ownerId, id, { excludedAllergens: [' dairy '], maxEtaMinutes: 25 }),
      mergeSessionConstraints(ownerId, id, { excludedAllergens: ['soya'], maxEtaMinutes: 40 }),
    ]);
    await mergeSessionConstraints(ownerId, id, { excludedAllergens: [], maxEtaMinutes: null });
    const reloaded = await getOrCreateChatSession(ownerId, id);
    expect([...reloaded.excludedAllergens].sort()).toEqual(['dairy', 'peanut', 'soy']);
    expect(reloaded.maxEtaMinutes).toBe(25);
  }, timeout);

  it('marks the high-value prompt once, then accepts a second approval after reload', async () => {
    const { id } = await getOrCreateChatSession(ownerId);
    const confirmationId = randomUUID();
    await setPendingConfirmation(ownerId, id, { confirmationId, total: 2300, requiresHighValueAck: true });
    const pending = await getOrCreateChatSession(ownerId, id);
    const firstTurn = await Promise.all([
      evaluateApprovalGate(pending, { userText: 'yes' }),
      evaluateApprovalGate(pending, { userText: 'yes' }),
    ]);
    expect(firstTurn).toContainEqual({ action: 'ask_high_value_confirm', confirmationId, total: 2300 });
    expect(firstTurn).toContainEqual({ action: 'none' });
    const prompted = await getOrCreateChatSession(ownerId, id);
    expect(prompted.highValuePrompted).toBe(true);
    expect(await evaluateApprovalGate(prompted, { userText: 'yes' }))
      .toEqual({ action: 'place_order', confirmationId, highValueAck: true });
    await clearPendingConfirmation(ownerId, id);
    expect(await getOrCreateChatSession(ownerId, id)).toMatchObject({
      pendingConfirmationId: null, pendingTotal: null, pendingRequiresHighValueAck: false, highValuePrompted: false,
    });
    expect(await evaluateApprovalGate(prompted, { userText: 'yes' })).toEqual({ action: 'none' });
  }, timeout);

  it('won’t approve a replaced preview or a preview superseded by tighter constraints', async () => {
    const { id } = await getOrCreateChatSession(ownerId);
    await setPendingConfirmation(ownerId, id, { confirmationId: randomUUID(), total: 2300, requiresHighValueAck: true });
    await evaluateApprovalGate(await getOrCreateChatSession(ownerId, id), { explicitConfirmButton: true });
    const oldPreview = await getOrCreateChatSession(ownerId, id);
    const confirmationId = randomUUID();
    await setPendingConfirmation(ownerId, id, { confirmationId, total: 500, requiresHighValueAck: false });
    expect(await evaluateApprovalGate(oldPreview, { highValueConfirmButton: true })).toEqual({ action: 'none' });
    const standard = await getOrCreateChatSession(ownerId, id);
    expect(standard.highValuePrompted).toBe(false);
    expect(await evaluateApprovalGate(standard, { explicitConfirmButton: true }))
      .toEqual({ action: 'place_order', confirmationId, highValueAck: false });
    expect(await evaluateApprovalGate(standard, { userText: 'cancel' })).toEqual({ action: 'reject' });
    await mergeSessionConstraints(ownerId, id, { excludedAllergens: ['peanut'] });
    expect(await evaluateApprovalGate(standard, { explicitConfirmButton: true })).toEqual({ action: 'none' });
    expect((await getOrCreateChatSession(ownerId, id)).pendingConfirmationId).toBeNull();
  }, timeout);
});
