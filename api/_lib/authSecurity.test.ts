import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iveo-auth-security-test-'));
process.env.IVEO_DATA_DIR = TEMP_DIR;
process.env.LOCAL_DATA_DIR = TEMP_DIR;
process.env.IVEO_DISABLE_REMOTE_DB = '1';
delete process.env.CLERK_SECRET_KEY;

const {
  verifyClerkRequest,
  resolveVerifiedRequestActor,
  clearClerkActorCacheForTests,
} = await import('./clerkAuth.ts');
const { mergeProfileForSave } = await import('./profileMerge.ts');
const {
  dbSaveProfile,
  dbGetProfile,
  dbSaveBlocks,
  dbGetBlocks,
  dbVerifyOwnership,
  dbSaveContact,
} = await import('./azureSql.ts');
const {
  handleGetMe,
  handleSaveProfile,
  handleSaveBlocks,
  handleUploadAvatar,
  handleUploadBackground,
  handleGetContacts,
  handleDeleteContacts,
  handleSetLinkPassword,
  handleGetProtectedLinkIds,
  handleDeleteAccount,
  handleGetAnalytics,
  handlePinterestTokenProfile,
  handleGetSubscription,
  handleCancelSubscription,
  handleReactivateSubscription,
  handleSwitchSubscriptionCycle,
  handleGetSubscriptionHistory,
  handleGetSubscriptionInvoice,
  handleAdminBillingInspect,
} = await import('./db-handlers.ts');
const { handlePatchAppearance } = await import('./appearance-handlers.ts');
const { POST: avatarPost } = await import('../avatar.ts');
const { GET: checkUsernameGet } = await import('../check-username.ts');
const { handleCreateOrder, handleVerifyPayment } = await import('../razorpay.ts');

function createMockRes() {
  const headers: Record<string, string> = {};
  const state: { statusCode: number; body: any } = { statusCode: 200, body: null };
  const res: any = {
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: any) {
      state.body = payload;
      return res;
    },
    send(payload: any) {
      state.body = payload;
      return res;
    },
    get state() {
      return state;
    },
  };
  return res;
}

function makeReq(opts: {
  method?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  params?: Record<string, string>;
  body?: any;
}) {
  return {
    method: opts.method || 'POST',
    headers: opts.headers || {},
    query: opts.query || {},
    params: opts.params || {},
    body: opts.body || {},
  } as any;
}

const TINY_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

describe('Phase 1 Authorization & Security Hardening', () => {
  const ALICE = {
    userId: 'user_alice_001',
    username: 'alice_sec',
    email: 'alice@example.com',
  };
  const BOB = {
    userId: 'user_bob_002',
    username: 'bob_sec',
    email: 'bob@example.com',
  };
  const LEGACY = {
    userId: 'owner',
    username: 'legacy_sec',
    email: 'legacy@example.com',
  };

  before(async () => {
    await dbSaveProfile(
      {
        userId: ALICE.userId,
        username: ALICE.username,
        primaryEmail: ALICE.email,
        displayName: 'Alice Original',
        bio: 'Alice bio',
        plan: 'free',
        createdAt: '2027-03-01T00:00:00.000Z',
      },
      { allowPrivilegedFields: true }
    );
    await dbSaveProfile(
      {
        userId: BOB.userId,
        username: BOB.username,
        primaryEmail: BOB.email,
        displayName: 'Bob Original',
        bio: 'Bob bio',
        plan: 'pro',
        createdAt: '2027-03-01T00:00:00.000Z',
      },
      { allowPrivilegedFields: true }
    );
    await dbSaveProfile(
      {
        userId: LEGACY.userId,
        username: LEGACY.username,
        primaryEmail: LEGACY.email,
        displayName: 'Legacy Profile',
        plan: 'free',
        createdAt: '2027-03-01T00:00:00.000Z',
      },
      { allowPrivilegedFields: true }
    );

    await dbSaveBlocks(BOB.username, [
      {
        id: 'bob-blk-1',
        kind: 'link',
        title: 'Bob Secret Link',
        url: 'https://bob.example.com',
        isActive: true,
        isArchived: false,
        position: 0,
      },
    ]);

    await dbSaveContact({
      id: 'bob-contact-1',
      userId: BOB.userId,
      username: BOB.username,
      linkId: 'bob-blk-1',
      email: 'lead@bob.example.com',
      formTitle: 'Bob Newsletter',
    });
  });

  after(() => {
    clearClerkActorCacheForTests();
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  });

  it('fails closed in production when CLERK_SECRET_KEY is unset (ignores x-user-id / x-user-email)', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevFailClosed = process.env.IVEO_AUTH_FAIL_CLOSED;
    const prevSecret = process.env.CLERK_SECRET_KEY;

    try {
      delete process.env.CLERK_SECRET_KEY;
      process.env.NODE_ENV = 'production';
      clearClerkActorCacheForTests();

      const spoofReq = makeReq({
        headers: {
          'x-user-id': BOB.userId,
          'x-user-email': 'support@iveo.site',
        },
        body: { username: BOB.username, displayName: 'Hacked' },
      });

      const clerkRes = await verifyClerkRequest(spoofReq);
      assert.equal(clerkRes.enforced, true);
      assert.equal(clerkRes.userId, null);
      assert.equal(clerkRes.verifiedByJwt, false);
      assert.equal(clerkRes.error, 'clerk_not_configured');

      const actor = await resolveVerifiedRequestActor(spoofReq);
      assert.equal(actor.enforced, true);
      assert.equal(actor.authenticated, false);
      assert.equal(actor.userId, null);
      assert.equal(actor.email, null);
      assert.equal(actor.emailVerified, false);

      const saveRes = createMockRes();
      await handleSaveProfile(spoofReq, saveRes);
      assert.equal(saveRes.state.statusCode, 401);

      const meRes = createMockRes();
      await handleGetMe(spoofReq, meRes);
      assert.equal(meRes.state.statusCode, 401);

      // Also check VERCEL_ENV=production independently
      delete process.env.NODE_ENV;
      process.env.VERCEL_ENV = 'production';
      const vercelRes = await verifyClerkRequest(spoofReq);
      assert.equal(vercelRes.enforced, true);
      assert.equal(vercelRes.userId, null);
      assert.equal(vercelRes.error, 'clerk_not_configured');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevFailClosed === undefined) delete process.env.IVEO_AUTH_FAIL_CLOSED;
      else process.env.IVEO_AUTH_FAIL_CLOSED = prevFailClosed;
      if (prevSecret === undefined) delete process.env.CLERK_SECRET_KEY;
      else process.env.CLERK_SECRET_KEY = prevSecret;
      clearClerkActorCacheForTests();
    }
  });

  it('dbVerifyOwnership rejects mismatched userId, email-only match, and legacy owner bypass', async () => {
    assert.equal(await dbVerifyOwnership(BOB.username, BOB.userId, null), true);
    assert.equal(await dbVerifyOwnership(BOB.username, ALICE.userId, null), false);
    // Email match alone MUST NOT grant access when userId mismatches
    assert.equal(await dbVerifyOwnership(BOB.username, ALICE.userId, BOB.email), false);
    // Legacy 'owner' record MUST NOT auto-grant access to arbitrary callers
    assert.equal(await dbVerifyOwnership(LEGACY.username, ALICE.userId, null), false);
    assert.equal(await dbVerifyOwnership(LEGACY.username, 'owner', null), false);
    // Empty userId MUST fail
    assert.equal(await dbVerifyOwnership(BOB.username, '', BOB.email), false);
    // Server-verified privileged email still works when userId is non-empty
    assert.equal(await dbVerifyOwnership(BOB.username, 'admin_uid_1', 'support@iveo.site'), true);
  });

  it('rejects anonymous requests with 401 on all private endpoints', async () => {
    const anonReq = (extra: Record<string, any> = {}) =>
      makeReq({
        body: { username: BOB.username, userId: BOB.userId, primaryEmail: BOB.email, ...extra },
        query: { username: BOB.username, userId: BOB.userId, email: BOB.email },
      });

    const checks: Array<[string, () => Promise<number>]> = [
      ['handleGetMe', async () => { const r = createMockRes(); await handleGetMe(anonReq(), r); return r.state.statusCode; }],
      ['handleSaveProfile', async () => { const r = createMockRes(); await handleSaveProfile(anonReq({ displayName: 'X' }), r); return r.state.statusCode; }],
      ['handleSaveBlocks', async () => { const r = createMockRes(); await handleSaveBlocks(anonReq({ blocks: [] }), r); return r.state.statusCode; }],
      ['handleUploadAvatar', async () => { const r = createMockRes(); await handleUploadAvatar(anonReq({ dataUrl: TINY_JPEG_DATA_URL }), r); return r.state.statusCode; }],
      ['handleUploadBackground', async () => { const r = createMockRes(); await handleUploadBackground(anonReq({ dataUrl: TINY_JPEG_DATA_URL }), r); return r.state.statusCode; }],
      ['handleGetContacts', async () => { const r = createMockRes(); await handleGetContacts(anonReq(), r); return r.state.statusCode; }],
      ['handleDeleteContacts', async () => { const r = createMockRes(); await handleDeleteContacts(anonReq(), r); return r.state.statusCode; }],
      ['handleSetLinkPassword', async () => { const r = createMockRes(); await handleSetLinkPassword(anonReq({ linkId: 'bob-blk-1', password: 'secret' }), r); return r.state.statusCode; }],
      ['handleGetProtectedLinkIds', async () => { const r = createMockRes(); await handleGetProtectedLinkIds(anonReq(), r); return r.state.statusCode; }],
      ['handleDeleteAccount', async () => { const r = createMockRes(); await handleDeleteAccount(anonReq(), r); return r.state.statusCode; }],
      ['handleGetAnalytics', async () => { const r = createMockRes(); await handleGetAnalytics(anonReq(), r); return r.state.statusCode; }],
      ['handleGetSubscription', async () => { const r = createMockRes(); await handleGetSubscription(anonReq(), r); return r.state.statusCode; }],
      ['handleCancelSubscription', async () => { const r = createMockRes(); await handleCancelSubscription(anonReq(), r); return r.state.statusCode; }],
      ['handleReactivateSubscription', async () => { const r = createMockRes(); await handleReactivateSubscription(anonReq(), r); return r.state.statusCode; }],
      ['handleSwitchSubscriptionCycle', async () => { const r = createMockRes(); await handleSwitchSubscriptionCycle(anonReq({ cycle: 'yearly' }), r); return r.state.statusCode; }],
      ['handleGetSubscriptionHistory', async () => { const r = createMockRes(); await handleGetSubscriptionHistory(anonReq(), r); return r.state.statusCode; }],
      ['handleGetSubscriptionInvoice', async () => { const r = createMockRes(); await handleGetSubscriptionInvoice(anonReq(), r); return r.state.statusCode; }],
      ['handlePatchAppearance', async () => { const r = createMockRes(); await handlePatchAppearance(anonReq({ patch: { vibeId: 'obsidian' } }), r); return r.state.statusCode; }],
      ['POST /api/avatar', async () => {
        const res = await avatarPost(new Request('http://localhost/api/avatar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: BOB.username, dataUrl: TINY_JPEG_DATA_URL }),
        }));
        return res.status;
      }],
      ['POST /api/razorpay/create-order', async () => {
        const res = await handleCreateOrder(new Request('http://localhost/api/razorpay/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: BOB.username, period: 'monthly', currency: 'INR' }),
        }));
        return res.status;
      }],
      ['POST /api/razorpay/verify-payment', async () => {
        const res = await handleVerifyPayment(new Request('http://localhost/api/razorpay/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: BOB.username,
            razorpay_order_id: 'ord_1',
            razorpay_payment_id: 'pay_1',
            razorpay_signature: 'sig_1',
          }),
        }));
        return res.status;
      }],
    ];

    for (const [label, fn] of checks) {
      const code = await fn();
      assert.equal(code, 401, `${label} should return 401 for anonymous caller, got ${code}`);
    }
  });

  it('blocks User A from reading or mutating User B data even when spoofing email/userId fields', async () => {
    const spoofedAliceHeaders = {
      'x-user-id': ALICE.userId,
      'x-user-email': BOB.email,
    };

    const attackReq = (extra: Record<string, any> = {}) =>
      makeReq({
        headers: spoofedAliceHeaders,
        query: { username: BOB.username, userId: BOB.userId, email: BOB.email },
        body: {
          username: BOB.username,
          userId: BOB.userId,
          primaryEmail: BOB.email,
          email: BOB.email,
          ...extra,
        },
      });

    // SaveProfile
    {
      const r = createMockRes();
      await handleSaveProfile(attackReq({ displayName: 'Hacked Bob' }), r);
      assert.equal(r.state.statusCode, 403);
      assert.equal((await dbGetProfile(BOB.username))?.displayName, 'Bob Original');
    }

    // SaveBlocks
    {
      const r = createMockRes();
      await handleSaveBlocks(attackReq({ blocks: [] }), r);
      assert.equal(r.state.statusCode, 403);
      assert.equal((await dbGetBlocks(BOB.username)).length, 1);
    }

    // UploadAvatar (db-handlers)
    {
      const r = createMockRes();
      await handleUploadAvatar(attackReq({ dataUrl: TINY_JPEG_DATA_URL }), r);
      assert.equal(r.state.statusCode, 403);
    }

    // POST /api/avatar (standalone Web handler)
    {
      const res = await avatarPost(new Request('http://localhost/api/avatar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...spoofedAliceHeaders },
        body: JSON.stringify({
          username: BOB.username,
          userId: BOB.userId,
          primaryEmail: BOB.email,
          dataUrl: TINY_JPEG_DATA_URL,
        }),
      }));
      assert.equal(res.status, 403);
    }

    // UploadBackground
    {
      const r = createMockRes();
      await handleUploadBackground(attackReq({ dataUrl: TINY_JPEG_DATA_URL }), r);
      assert.equal(r.state.statusCode, 403);
    }

    // Contacts GET & DELETE (including all=true)
    {
      const r = createMockRes();
      await handleGetContacts(attackReq(), r);
      assert.equal(r.state.statusCode, 403);
    }
    {
      const r = createMockRes();
      await handleDeleteContacts(makeReq({
        headers: spoofedAliceHeaders,
        query: { username: BOB.username, all: 'true' },
      }), r);
      assert.equal(r.state.statusCode, 403);
    }

    // Analytics
    {
      const r = createMockRes();
      await handleGetAnalytics(attackReq(), r);
      assert.equal(r.state.statusCode, 403);
    }

    // Link passwords & protected IDs
    {
      const r = createMockRes();
      await handleSetLinkPassword(attackReq({ linkId: 'bob-blk-1', password: 'hacked' }), r);
      assert.equal(r.state.statusCode, 403);
    }
    {
      const r = createMockRes();
      await handleGetProtectedLinkIds(attackReq(), r);
      assert.equal(r.state.statusCode, 403);
    }

    // Account deletion
    {
      const r = createMockRes();
      await handleDeleteAccount(attackReq(), r);
      assert.equal(r.state.statusCode, 403);
      assert.notEqual((await dbGetProfile(BOB.username))?.status, 'deleted_pending');
    }

    // Subscription endpoints
    for (const [label, fn] of [
      ['handleGetSubscription', handleGetSubscription],
      ['handleCancelSubscription', handleCancelSubscription],
      ['handleReactivateSubscription', handleReactivateSubscription],
      ['handleSwitchSubscriptionCycle', handleSwitchSubscriptionCycle],
      ['handleGetSubscriptionHistory', handleGetSubscriptionHistory],
      ['handleGetSubscriptionInvoice', handleGetSubscriptionInvoice],
    ] as const) {
      const r = createMockRes();
      await fn(attackReq({ cycle: 'yearly' }), r);
      assert.equal(r.state.statusCode, 403, `${label} should forbid User A editing User B`);
    }

    // Appearance patch
    {
      const r = createMockRes();
      await handlePatchAppearance(attackReq({ patch: { vibeId: 'obsidian' } }), r);
      assert.equal(r.state.statusCode, 403);
    }

    // Razorpay create-order & verify-payment for Bob's username
    {
      const orderRes = await handleCreateOrder(new Request('http://localhost/api/razorpay/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...spoofedAliceHeaders },
        body: JSON.stringify({ username: BOB.username, userId: BOB.userId, period: 'monthly', currency: 'INR' }),
      }));
      assert.equal(orderRes.status, 403);

      const verifyRes = await handleVerifyPayment(new Request('http://localhost/api/razorpay/verify-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...spoofedAliceHeaders },
        body: JSON.stringify({
          username: BOB.username,
          userId: BOB.userId,
          razorpay_order_id: 'ord_spoof',
          razorpay_payment_id: 'pay_spoof',
          razorpay_signature: 'sig_spoof',
        }),
      }));
      assert.equal(verifyRes.status, 403);
    }
  });

  it('prevents privilege escalation on plan, subscription, createdAt, status, isPro, and admin headers', async () => {
    // 1. mergeProfileForSave defaults to allowPrivilegedFields: false
    const existingAlice = (await dbGetProfile(ALICE.username))!;
    const merged = mergeProfileForSave(
      existingAlice,
      {
        userId: ALICE.userId,
        username: ALICE.username,
        displayName: 'Alice Safe',
        plan: 'pro',
        subscription: { status: 'active', cycle: 'yearly' } as any,
        createdAt: '2020-01-01T00:00:00.000Z',
        primaryEmail: 'attacker@evil.example',
        status: 'suspended',
      },
      false
    );
    assert.equal(merged.displayName, 'Alice Safe');
    assert.equal(merged.plan, 'free');
    assert.equal(merged.createdAt, '2027-03-01T00:00:00.000Z');
    assert.equal(merged.primaryEmail, ALICE.email);
    assert.notEqual(merged.status, 'suspended');
    assert.equal(merged.subscription, null);

    // 2. handleSaveProfile ignores client-sent plan, subscription, createdAt, primaryEmail, status
    const saveRes = createMockRes();
    await handleSaveProfile(
      makeReq({
        headers: { 'x-user-id': ALICE.userId, 'x-user-email': ALICE.email },
        body: {
          username: ALICE.username,
          displayName: 'Alice Updated',
          plan: 'pro',
          subscription: { status: 'active', cycle: 'yearly' },
          createdAt: '2020-01-01T00:00:00.000Z',
          primaryEmail: 'support@iveo.site',
          status: 'deleted',
        },
      }),
      saveRes
    );
    assert.equal(saveRes.state.statusCode, 200);
    const aliceAfter = await dbGetProfile(ALICE.username);
    assert.equal(aliceAfter?.displayName, 'Alice Updated');
    assert.equal(aliceAfter?.plan, 'free');
    assert.equal(aliceAfter?.createdAt, '2027-03-01T00:00:00.000Z');
    assert.equal(aliceAfter?.primaryEmail, ALICE.email);
    assert.notEqual(aliceAfter?.status, 'deleted');

    // 3. handleGetAnalytics ignores spoofed ?isPro=true for free user
    const analyticsRes = createMockRes();
    await handleGetAnalytics(
      makeReq({
        method: 'GET',
        headers: { 'x-user-id': ALICE.userId, 'x-user-email': ALICE.email },
        query: {
          username: ALICE.username,
          from: '2026-11-01',
          to: '2026-11-30',
          isPro: 'true',
        },
      }),
      analyticsRes
    );
    assert.equal(analyticsRes.state.statusCode, 200);
    assert.equal(analyticsRes.state.body.isPro, false);

    // 4. handlePinterestTokenProfile rejects spoofed non-admin / unverified x-user-email
    const pinRes = createMockRes();
    await handlePinterestTokenProfile(
      makeReq({
        method: 'GET',
        headers: { 'x-user-id': ALICE.userId, 'x-user-email': 'not-admin@example.com' },
      }),
      pinRes
    );
    assert.equal(pinRes.state.statusCode, 403);

    // 5. Admin billing endpoint rejects non-admin caller
    const billRes = createMockRes();
    await handleAdminBillingInspect(
      makeReq({
        method: 'GET',
        headers: { 'x-user-id': ALICE.userId, 'x-user-email': 'not-admin@example.com' },
        query: { username: BOB.username },
      }),
      billRes
    );
    assert.equal(billRes.state.statusCode, 403);

    // 6. check-username ignores spoofed ?email=support@iveo.site for reserved names
    const reservedRes = await checkUsernameGet(
      new Request('http://localhost/api/check-username?u=admin&email=support@iveo.site', {
        headers: { 'x-user-email': 'support@iveo.site' },
      })
    );
    const reservedJson: any = await reservedRes.json();
    assert.equal(reservedJson.available, false);
  });

  it('keeps dev preview JWKS fallback strictly cryptographic and disabled on production/iveo.site', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevSecret = process.env.CLERK_SECRET_KEY;

    try {
      process.env.CLERK_SECRET_KEY = 'sk_live_test_dummy_key_for_unit_test_000000000000';
      delete process.env.VERCEL_ENV;
      process.env.NODE_ENV = 'development';
      clearClerkActorCacheForTests();

      const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'fake-kid' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({
        sub: BOB.userId,
        iss: 'https://cosmic-anteater-1143.clerk.accounts.dev',
        exp: Math.floor(Date.now() / 1000) + 3600,
      })).toString('base64url');
      const forgedToken = `${header}.${payload}.forged_signature`;

      // Forged token MUST be rejected even on localhost preview host
      const localReq = makeReq({
        headers: {
          host: 'localhost:3000',
          authorization: `Bearer ${forgedToken}`,
          'x-user-id': BOB.userId,
        },
      });
      const localRes = await verifyClerkRequest(localReq);
      assert.equal(localRes.enforced, true);
      assert.equal(localRes.userId, null);
      assert.equal(localRes.verifiedByJwt, false);
      assert.equal(localRes.error, 'invalid_bearer_token');

      // Production host (iveo.site) MUST reject unverified token without dev fallback
      const prodHostReq = makeReq({
        headers: {
          host: 'iveo.site',
          authorization: `Bearer ${forgedToken}`,
        },
      });
      const prodHostRes = await verifyClerkRequest(prodHostReq);
      assert.equal(prodHostRes.enforced, true);
      assert.equal(prodHostRes.userId, null);
      assert.equal(prodHostRes.verifiedByJwt, false);

      // VERCEL_ENV=production MUST fail closed when CLERK_SECRET_KEY is missing even with forged token
      delete process.env.CLERK_SECRET_KEY;
      process.env.VERCEL_ENV = 'production';
      const vercelRes = await verifyClerkRequest(localReq);
      assert.equal(vercelRes.enforced, true);
      assert.equal(vercelRes.userId, null);
      assert.equal(vercelRes.error, 'clerk_not_configured');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevSecret === undefined) delete process.env.CLERK_SECRET_KEY;
      else process.env.CLERK_SECRET_KEY = prevSecret;
      clearClerkActorCacheForTests();
    }
  });

  it('verifies valid RS256 Clerk JWT cryptographically in production when CLERK_SECRET_KEY is unset (no header trust, no admin escalation)', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevSecret = process.env.CLERK_SECRET_KEY;
    const prevJwtKey = process.env.CLERK_JWT_KEY;

    const cryptoMod = await import('node:crypto');
    const { privateKey, publicKey } = cryptoMod.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const signJwt = (payloadObj: Record<string, any>) => {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
      const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
      const sig = cryptoMod.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
      return `${h}.${p}.${sig}`;
    };

    try {
      delete process.env.CLERK_SECRET_KEY;
      process.env.VERCEL_ENV = 'production';
      process.env.CLERK_JWT_KEY = pubPem;
      clearClerkActorCacheForTests();

      const now = Math.floor(Date.now() / 1000);
      const validToken = signJwt({
        sub: ALICE.userId,
        iss: 'https://clerk.iveo.site',
        email: 'support@iveo.site',
        exp: now + 300,
        nbf: now - 5,
      });

      const okReq = makeReq({
        headers: {
          host: 'iveo.site',
          authorization: `Bearer ${validToken}`,
          'x-user-id': BOB.userId,
          'x-user-email': 'support@iveo.site',
        },
      });
      const actor = await resolveVerifiedRequestActor(okReq);
      assert.equal(actor.enforced, true);
      assert.equal(actor.authenticated, true);
      assert.equal(actor.verifiedByJwt, true);
      assert.equal(actor.userId, ALICE.userId);
      // MUST ignore spoofed x-user-id/email and never mark emailVerified on JWKS-only path
      assert.equal(actor.email, null);
      assert.equal(actor.emailVerified, false);

      // Expired token MUST fail closed
      const expiredToken = signJwt({
        sub: ALICE.userId,
        iss: 'https://clerk.iveo.site',
        exp: now - 120,
      });
      const expReq = makeReq({
        headers: { host: 'iveo.site', authorization: `Bearer ${expiredToken}` },
      });
      const expActor = await resolveVerifiedRequestActor(expReq);
      assert.equal(expActor.authenticated, false);
      assert.equal(expActor.userId, null);

      // Tampered payload MUST fail closed
      const [h, , s] = validToken.split('.');
      const tampered = `${h}.${Buffer.from(JSON.stringify({ sub: BOB.userId, iss: 'https://clerk.iveo.site', exp: now + 300 })).toString('base64url')}.${s}`;
      const tampReq = makeReq({
        headers: { host: 'iveo.site', authorization: `Bearer ${tampered}` },
      });
      const tampActor = await resolveVerifiedRequestActor(tampReq);
      assert.equal(tampActor.authenticated, false);
      assert.equal(tampActor.userId, null);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevSecret === undefined) delete process.env.CLERK_SECRET_KEY;
      else process.env.CLERK_SECRET_KEY = prevSecret;
      if (prevJwtKey === undefined) delete process.env.CLERK_JWT_KEY;
      else process.env.CLERK_JWT_KEY = prevJwtKey;
      clearClerkActorCacheForTests();
    }
  });
});
