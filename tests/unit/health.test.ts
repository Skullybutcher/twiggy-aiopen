import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/health/route';

const { execute, getDb } = vi.hoisted(() => ({ execute: vi.fn(), getDb: vi.fn() }));
vi.mock('@/db', () => ({ getDb }));

beforeEach(() => {
  vi.resetAllMocks();
  getDb.mockReturnValue({ execute });
});

describe('GET /api/health', () => {
  it('checks the database and returns HTTP 200 on success', async () => {
    execute.mockResolvedValue([{ '?column?': 1 }]);
    const response = await GET();
    expect(execute).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', db: 'connected' });
  });

  it('returns HTTP 503 without leaking database errors', async () => {
    execute.mockRejectedValue(new Error('private connection details'));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'error', db: 'disconnected' });
  });

  it('returns HTTP 503 when database configuration is unavailable', async () => {
    getDb.mockImplementation(() => { throw new Error('DATABASE_URL is required'); });
    const response = await GET();
    expect(execute).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'error', db: 'disconnected' });
  });
});
