// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import { lotteryParticipation } from '../_routes/root/lottery-snapshot.js';
import { loadCurrentLotteryParticipation } from '../_routes/root/summer-lottery-backend.js';

const response = () => ({
  headers: {},
  setHeader(name, value) { this.headers[name] = value; },
  getHeader(name) { return this.headers[name]; },
  status(status) { this.statusCode = status; return this; },
  json(body) { this.body = body; return this; },
});

describe('native lottery participation', () => {
  it('uses the authenticated owner and returns a private response', async () => {
    const admin = {};
    const load = vi.fn().mockResolvedValue({ campaignId: 'event' });
    const res = response();
    await lotteryParticipation({ method: 'GET', headers: {}, query: { ownerId: 'other' } }, res, {
      getAdmin: () => admin, authenticate: async () => ({ ok: true, user: { id: 'owner' } }), load,
    });
    expect(load).toHaveBeenCalledWith(admin, 'owner');
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(res.body).toEqual({ success: true, data: { campaignId: 'event' }, meta: { ownerId: 'owner' } });
  });

  it('requires authentication and prohibits writes', async () => {
    const load = vi.fn();
    const deps = { getAdmin: () => ({}), authenticate: async () => ({ ok: false, status: 401 }), load };
    const unauthenticated = response();
    const write = response();
    await lotteryParticipation({ method: 'GET', headers: {} }, unauthenticated, deps);
    await lotteryParticipation({ method: 'POST', headers: {} }, write, deps);
    expect(unauthenticated.statusCode).toBe(401);
    expect(write.statusCode).toBe(405);
    expect(load).not.toHaveBeenCalled();
  });

  it('scopes database reads and exposes only public entry fields and claim status', async () => {
    const reads = {};
    const rows = {
      summer_lottery_campaigns: { id: 'event', drawn_at: '2026-11-21T03:00:00Z' },
      summer_lottery_entries: { id: 'internal', public_id: 'public', entry_number: 4, eligible: true, created_at: '2026-11-20T00:00:00Z', contact_private: 'secret' },
      summer_lottery_winners: { prize_tier: 'first', winner_order: 1, claim_status: 'pending' },
    };
    const db = { from(table) {
      const where = [];
      reads[table] = where;
      return {
        select() { return this; },
        eq(key, value) { where.push([key, value]); return this; },
        async maybeSingle() { return { data: rows[table] }; },
      };
    } };
    const own = await loadCurrentLotteryParticipation(db, 'owner');
    expect(own).toEqual({ campaignId: 'event', entry: { publicId: 'public', entryNumber: 4, eligible: true,
      createdAt: '2026-11-20T00:00:00Z' }, ownWinner: { prizeTier: 'first', winnerOrder: 1, claimStatus: 'pending' } });
    const scope = [['campaign_id', 'event'], ['user_id', 'owner']];
    expect(reads.summer_lottery_entries).toEqual(scope);
    expect(reads.summer_lottery_winners).toEqual(scope);
  });
});
