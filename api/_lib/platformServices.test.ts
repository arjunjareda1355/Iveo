import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iveo-platform-services-test-'));
process.env.IVEO_DATA_DIR = TEMP_DIR;
process.env.LOCAL_DATA_DIR = TEMP_DIR;
process.env.IVEO_DISABLE_REMOTE_DB = '1';
delete process.env.CLERK_SECRET_KEY;

const {
  dbSaveProfile,
  dbGetProfile,
  dbGetBlocks,
} = await import('./azureSql.ts');
const { validateUsernameServer } = await import('./usernames.ts');
const { validateUsername } = await import('../../src/lib/username-rules.ts');
const {
  getProfileForActor,
  updateProfileForActor,
  validateWhatsAppWithCountryCode,
  listBlocksForActor,
  createBlockForActor,
  updateBlockForActor,
  deleteBlockForActor,
  reorderBlocksForActor,
  getAppearanceForActor,
  updateAppearanceForActor,
  computePageDiff,
  listRevisions,
  getRevision,
  restoreRevision,
  listAuditLog,
  recordAuditEvent,
  sanitizeAuditMetadata,
  createNamedSnapshot,
  listNamedSnapshots,
  restoreNamedSnapshot,
  deleteNamedSnapshot,
  hashSecretToken,
  storeInsertApiToken,
  storeFindApiTokenByHash,
  storeListApiTokensByUser,
  storeSaveOAuthToken,
  storeFindOAuthTokenByHash,
  generateOpaqueId,
  resetPlatformSchemaCacheForTests,
} = await import('./services/index.ts');
const { handleSaveProfile, handleSaveBlocks } = await import('./db-handlers.ts');
const { handlePatchAppearance } = await import('./appearance-handlers.ts');
const { clearClerkActorCacheForTests } = await import('./clerkAuth.ts');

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
  body?: any;
}) {
  return {
    method: opts.method || 'POST',
    headers: opts.headers || {},
    query: opts.query || {},
    params: {},
    body: opts.body || {},
  } as any;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Phase 2 Platform Services, Revisions, Audit Log & Store', () => {
  const ALICE = {
    userId: 'user_p2_alice',
    username: 'p2alice',
    email: 'p2alice@example.com',
  };
  const BOB = {
    userId: 'user_p2_bob',
    username: 'p2bob',
    email: 'p2bob@example.com',
  };

  const aliceActor = {
    userId: ALICE.userId,
    email: ALICE.email,
    emailVerified: true,
    source: 'dashboard' as const,
    actorId: ALICE.userId,
    actorLabel: 'Dashboard',
  };
  const bobActor = {
    userId: BOB.userId,
    email: BOB.email,
    emailVerified: true,
    source: 'api' as const,
    actorId: 'tok_bob_1',
    actorLabel: 'Bob API Token',
  };
  const anonActor = {
    userId: '',
    email: null,
    emailVerified: false,
    source: 'dashboard' as const,
    actorId: '',
    actorLabel: 'Anon',
  };

  before(async () => {
    await dbSaveProfile(
      {
        userId: ALICE.userId,
        username: ALICE.username,
        primaryEmail: ALICE.email,
        displayName: 'Alice Initial',
        bio: 'Initial bio',
        plan: 'free',
        createdAt: '2027-04-01T00:00:00.000Z',
        vibeId: 'clean',
      },
      { allowPrivilegedFields: true }
    );
    await dbSaveProfile(
      {
        userId: BOB.userId,
        username: BOB.username,
        primaryEmail: BOB.email,
        displayName: 'Bob Initial',
        bio: 'Bob bio',
        plan: 'pro',
        createdAt: '2027-04-01T00:00:00.000Z',
      },
      { allowPrivilegedFields: true }
    );
  });

  after(() => {
    resetPlatformSchemaCacheForTests();
    clearClerkActorCacheForTests();
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  });

  it('rejects reserved handles mcp, developers, and oauth on server and client', () => {
    for (const handle of ['mcp', 'developers', 'oauth']) {
      const serverRes = validateUsernameServer(handle);
      assert.equal(serverRes.ok, false, `server should reserve ${handle}`);
      assert.equal(serverRes.reason, 'reserved');

      const clientRes = validateUsername(handle);
      assert.equal(clientRes.ok, false, `client should reserve ${handle}`);
      assert.equal(clientRes.reason, 'reserved');
    }
  });

  it('validates WhatsApp numbers strictly in E.164 format with country code', () => {
    assert.equal(validateWhatsAppWithCountryCode('+1 415-555-0123'), '+14155550123');
    assert.equal(validateWhatsAppWithCountryCode('+91 (823) 353-8355'), '+918233538355');
    assert.equal(validateWhatsAppWithCountryCode(''), null);
    assert.equal(validateWhatsAppWithCountryCode(null), null);
    assert.equal(validateWhatsAppWithCountryCode(undefined), undefined);
    // Rejects bare numbers without country code / leading +
    assert.equal(validateWhatsAppWithCountryCode('8233538355'), undefined);
    assert.equal(validateWhatsAppWithCountryCode('0014155550123'), undefined);
    assert.equal(validateWhatsAppWithCountryCode('+0123456789'), undefined);
    assert.equal(validateWhatsAppWithCountryCode('+12'), undefined);
  });

  it('enforces 401 for anonymous and 403 for cross-user access across all services', async () => {
    const anonChecks = [
      () => getProfileForActor(anonActor, ALICE.username),
      () => updateProfileForActor(anonActor, ALICE.username, { displayName: 'X' }),
      () => listBlocksForActor(anonActor, ALICE.username),
      () => createBlockForActor(anonActor, ALICE.username, { kind: 'link', title: 'T', url: 'https://example.com' }),
      () => updateBlockForActor(anonActor, ALICE.username, 'id-1', { title: 'T2' }),
      () => deleteBlockForActor(anonActor, ALICE.username, 'id-1'),
      () => reorderBlocksForActor(anonActor, ALICE.username, ['id-1']),
      () => getAppearanceForActor(anonActor, ALICE.username),
      () => updateAppearanceForActor(anonActor, ALICE.username, { vibeId: 'obsidian' }),
      () => listRevisions(anonActor, ALICE.username),
      () => getRevision(anonActor, ALICE.username, 'rev_1'),
      () => restoreRevision(anonActor, ALICE.username, 'rev_1'),
      () => listAuditLog(anonActor, ALICE.username),
      () => createNamedSnapshot(anonActor, ALICE.username, { name: 'Snap' }),
      () => listNamedSnapshots(anonActor, ALICE.username),
      () => restoreNamedSnapshot(anonActor, ALICE.username, 'snap_1'),
      () => deleteNamedSnapshot(anonActor, ALICE.username, 'snap_1'),
    ];
    for (const run of anonChecks) {
      const res = await run();
      assert.equal(res.ok, false);
      assert.equal(res.status, 401);
    }

    const crossChecks = [
      () => getProfileForActor(bobActor, ALICE.username),
      () => updateProfileForActor(bobActor, ALICE.username, { displayName: 'Hacked' }),
      () => listBlocksForActor(bobActor, ALICE.username),
      () => createBlockForActor(bobActor, ALICE.username, { kind: 'link', title: 'T', url: 'https://example.com' }),
      () => updateBlockForActor(bobActor, ALICE.username, 'id-1', { title: 'T2' }),
      () => deleteBlockForActor(bobActor, ALICE.username, 'id-1'),
      () => reorderBlocksForActor(bobActor, ALICE.username, ['id-1']),
      () => getAppearanceForActor(bobActor, ALICE.username),
      () => updateAppearanceForActor(bobActor, ALICE.username, { vibeId: 'obsidian' }),
      () => listRevisions(bobActor, ALICE.username),
      () => getRevision(bobActor, ALICE.username, 'rev_1'),
      () => restoreRevision(bobActor, ALICE.username, 'rev_1'),
      () => listAuditLog(bobActor, ALICE.username),
      () => createNamedSnapshot(bobActor, ALICE.username, { name: 'Snap' }),
      () => listNamedSnapshots(bobActor, ALICE.username),
      () => restoreNamedSnapshot(bobActor, ALICE.username, 'snap_1'),
      () => deleteNamedSnapshot(bobActor, ALICE.username, 'snap_1'),
    ];
    for (const run of crossChecks) {
      const res = await run();
      assert.equal(res.ok, false);
      assert.equal(res.status, 403);
    }
  });

  it('updates profile via service with validation and preserves privileged fields', async () => {
    const badWa = await updateProfileForActor(aliceActor, ALICE.username, {
      whatsappNumber: '8233538355',
    });
    assert.equal(badWa.ok, false);
    assert.equal(badWa.status, 400);

    const badStatus = await updateProfileForActor(aliceActor, ALICE.username, {
      status: 'suspended' as any,
    });
    assert.equal(badStatus.ok, false);
    assert.equal(badStatus.status, 400);

    let invalidated = '';
    const updated = await updateProfileForActor(
      aliceActor,
      ALICE.username,
      {
        displayName: 'Alice v2',
        bio: 'Updated bio',
        whatsappNumber: '+1 415 555 0199',
        ...( { plan: 'pro', createdAt: '2020-01-01T00:00:00.000Z', primaryEmail: 'spoof@evil.com' } as any ),
      },
      { onCacheInvalidate: (u) => { invalidated = u; } }
    );
    assert.equal(updated.ok, true);
    assert.equal(invalidated, ALICE.username);
    assert.ok(updated.revisionId);
    assert.equal(updated.data.displayName, 'Alice v2');
    assert.equal(updated.data.whatsappNumber, '+14155550199');
    assert.equal(updated.data.plan, 'free');
    assert.equal(updated.data.createdAt, '2027-04-01T00:00:00.000Z');
    assert.equal(updated.data.primaryEmail, ALICE.email);
  });

  it('supports blocks CRUD, validates kinds and URLs, and preserves omitted blocks on reorder', async () => {
    const badKind = await createBlockForActor(aliceActor, ALICE.username, {
      kind: 'evil_widget',
      title: 'Nope',
    });
    assert.equal(badKind.ok, false);
    assert.equal(badKind.status, 400);

    const badUrl = await createBlockForActor(aliceActor, ALICE.username, {
      kind: 'link',
      title: 'Bad',
      url: 'javascript:alert(1)',
    });
    assert.equal(badUrl.ok, false);
    assert.equal(badUrl.status, 400);

    const b1 = await createBlockForActor(aliceActor, ALICE.username, {
      id: 'blk_1',
      kind: 'link',
      title: 'Website',
      url: 'https://alice.example.com',
      position: 0,
    });
    const b2 = await createBlockForActor(aliceActor, ALICE.username, {
      id: 'blk_2',
      kind: 'newsletter' in {} ? 'signup' : 'signup',
      title: 'Newsletter',
      position: 1,
    });
    const b3 = await createBlockForActor(aliceActor, ALICE.username, {
      id: 'blk_3',
      kind: 'divider',
      title: '',
      position: 2,
    });
    assert.equal(b1.ok, true);
    assert.equal(b2.ok, true);
    assert.equal(b3.ok, true);

    const updateBadUrl = await updateBlockForActor(aliceActor, ALICE.username, 'blk_1', {
      url: 'data:text/html,<script>alert(1)</script>',
    });
    assert.equal(updateBadUrl.ok, false);
    assert.equal(updateBadUrl.status, 400);

    const updated = await updateBlockForActor(aliceActor, ALICE.username, 'blk_1', {
      title: 'Main Website',
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.data.title, 'Main Website');

    // Reorder specifying only blk_2 and blk_1 — blk_3 must be preserved at the end
    const reordered = await reorderBlocksForActor(aliceActor, ALICE.username, ['blk_2', 'blk_1']);
    assert.equal(reordered.ok, true);
    assert.deepEqual(
      reordered.data.map((b: any) => b.id),
      ['blk_2', 'blk_1', 'blk_3']
    );
    assert.deepEqual(
      reordered.data.map((b: any) => b.position),
      [0, 1, 2]
    );

    const deleted = await deleteBlockForActor(aliceActor, ALICE.username, 'blk_3');
    assert.equal(deleted.ok, true);
    assert.equal(deleted.data.remainingCount, 2);

    const remaining = await listBlocksForActor(aliceActor, ALICE.username);
    assert.equal(remaining.ok, true);
    assert.equal(remaining.data.length, 2);
  });

  it('computes diffs, paginates revisions, and restores snapshots without overwriting privileged fields', async () => {
    const diff = computePageDiff(
      {
        username: ALICE.username,
        capturedAt: '2026-01-01T00:00:00.000Z',
        profile: { displayName: 'A', bio: 'old', plan: 'free' },
        blocks: [{ id: '1', title: 'One' }, { id: '2', title: 'Two' }],
        appearance: { vibeId: 'clean' },
      },
      {
        username: ALICE.username,
        capturedAt: '2026-01-02T00:00:00.000Z',
        profile: { displayName: 'B', bio: 'old', plan: 'pro' },
        blocks: [{ id: '2', title: 'Two' }, { id: '1', title: 'One Edited' }, { id: '3', title: 'Three' }],
        appearance: { vibeId: 'obsidian' },
      }
    );
    assert.deepEqual(diff.profileFields, ['displayName']); // plan ignored in diff
    assert.deepEqual(diff.appearanceFields, ['vibeId']);
    assert.deepEqual(diff.addedBlockIds, ['3']);
    assert.deepEqual(diff.updatedBlockIds, ['1']);
    assert.equal(diff.removedBlockIds.length, 0);
    assert.equal(diff.reordered, true);

    const appUpdate = await updateAppearanceForActor(aliceActor, ALICE.username, {
      vibeId: 'obsidian',
      buttonShape: 'pill',
    });
    assert.equal(appUpdate.ok, true);

    const page1 = await listRevisions(aliceActor, ALICE.username, { limit: 2, offset: 0 });
    assert.equal(page1.ok, true);
    assert.equal(page1.data.items.length, 2);
    assert.equal(page1.data.hasMore, true);
    assert.equal(page1.data.items[0].snapshot, undefined);

    // Find the revision right after profile update to "Alice v2" (before appearance update)
    const allRevs = await listRevisions(aliceActor, ALICE.username, { limit: 50, includeSnapshot: true });
    assert.equal(allRevs.ok, true);
    const v2Rev = allRevs.data.items.find((r) => r.snapshot?.profile?.displayName === 'Alice v2' && r.snapshot?.blocks?.length === 0);
    assert.ok(v2Rev, 'expected revision with Alice v2 and 0 blocks');

    // Mutate Alice's privileged plan to pro via billing-style save before restore
    await dbSaveProfile(
      { userId: ALICE.userId, username: ALICE.username, plan: 'pro', displayName: 'Alice Later' },
      { allowPrivilegedFields: true }
    );

    const restored = await restoreRevision(aliceActor, ALICE.username, v2Rev.id);
    assert.equal(restored.ok, true);
    assert.equal(restored.data.revision.restoredFromId, v2Rev.id);
    assert.equal(restored.data.revision.source, 'restore');

    const aliceAfter = await dbGetProfile(ALICE.username);
    assert.equal(aliceAfter?.displayName, 'Alice v2');
    assert.equal(aliceAfter?.plan, 'pro', 'restore must preserve current privileged plan');
    assert.equal((await dbGetBlocks(ALICE.username)).length, 0);
  });

  it('supports named snapshots CRUD and restore', async () => {
    await updateProfileForActor(aliceActor, ALICE.username, { displayName: 'Before Snap' });
    const created = await createNamedSnapshot(aliceActor, ALICE.username, {
      name: 'Launch Checkpoint',
      description: 'Saved before campaign edits',
    });
    assert.equal(created.ok, true);
    assert.equal(created.data.name, 'Launch Checkpoint');

    const listRes = await listNamedSnapshots(aliceActor, ALICE.username);
    assert.equal(listRes.ok, true);
    assert.equal(listRes.data.total, 1);
    assert.equal(listRes.data.items[0].snapshot, undefined);

    await updateProfileForActor(aliceActor, ALICE.username, { displayName: 'After Campaign' });
    const snapRestored = await restoreNamedSnapshot(aliceActor, ALICE.username, created.data.id);
    assert.equal(snapRestored.ok, true);
    assert.equal((await dbGetProfile(ALICE.username))?.displayName, 'Before Snap');

    const deleted = await deleteNamedSnapshot(aliceActor, ALICE.username, created.data.id);
    assert.equal(deleted.ok, true);
    const listAfter = await listNamedSnapshots(aliceActor, ALICE.username);
    assert.equal(listAfter.ok, true);
    assert.equal(listAfter.data.total, 0);
  });

  it('redacts sensitive metadata in audit logs and supports filtering', async () => {
    const cleaned = sanitizeAuditMetadata({
      changedKeys: ['displayName'],
      accessToken: 'raw-access-token',
      clientSecret: 'super-secret',
      password: 'pw',
      apiKey: 'iveo_pat_123',
      nested: {
        tokenHash: 'abc123',
        authorizationHeader: 'Bearer xyz',
        safeField: 'ok',
      },
    });
    assert.deepEqual(cleaned.changedKeys, ['displayName']);
    assert.equal(cleaned.accessToken, '[redacted]');
    assert.equal(cleaned.clientSecret, '[redacted]');
    assert.equal(cleaned.password, '[redacted]');
    assert.equal(cleaned.apiKey, '[redacted]');
    assert.equal((cleaned.nested as any).tokenHash, '[redacted]');
    assert.equal((cleaned.nested as any).authorizationHeader, '[redacted]');
    assert.equal((cleaned.nested as any).safeField, 'ok');

    await recordAuditEvent({
      actor: { ...aliceActor, source: 'mcp', actorId: 'cli_1', actorLabel: 'Claude' },
      username: ALICE.username,
      action: 'mcp.test_denied',
      targetType: 'block',
      status: 'denied',
      metadata: { secretValue: 'do-not-store', note: 'blocked' },
    });

    const filtered = await listAuditLog(aliceActor, ALICE.username, {
      source: 'mcp',
      action: 'mcp.test_denied',
      targetType: 'block',
      status: 'denied',
    });
    assert.equal(filtered.ok, true);
    assert.equal(filtered.data.total, 1);
    assert.equal(filtered.data.items[0].metadata.secretValue, '[redacted]');
    assert.equal(filtered.data.items[0].metadata.note, 'blocked');
  });

  it('hashes API and OAuth tokens and never exposes tokenHash when listing API tokens', async () => {
    const rawApiToken = 'iveo_pat_example_secret_value_1234';
    const apiHash = hashSecretToken(rawApiToken);
    assert.notEqual(apiHash, rawApiToken);
    assert.equal(apiHash.length, 64);

    await storeInsertApiToken({
      id: generateOpaqueId('pat'),
      userId: ALICE.userId,
      username: ALICE.username,
      name: 'CI Token',
      tokenPrefix: 'iveo_pat_',
      tokenLast4: '1234',
      tokenHash: apiHash,
      scopes: ['page:read', 'blocks:write'],
      status: 'active',
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });

    const foundApi = await storeFindApiTokenByHash(apiHash);
    assert.ok(foundApi);
    assert.equal(foundApi.tokenLast4, '1234');

    const listedApi = await storeListApiTokensByUser(ALICE.userId);
    assert.equal(listedApi.length, 1);
    assert.equal('tokenHash' in listedApi[0], false);
    assert.equal(listedApi[0].tokenLast4, '1234');

    const rawOAuth = 'iveo_oauth_raw_secret_token_9876';
    const oauthHash = hashSecretToken(rawOAuth);
    await storeSaveOAuthToken({
      id: generateOpaqueId('oa'),
      userId: ALICE.userId,
      username: ALICE.username,
      clientId: 'mcp_client_1',
      tokenType: 'access',
      tokenHash: oauthHash,
      scope: 'page:read',
      codeChallenge: null,
      codeChallengeMethod: null,
      redirectUri: null,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      consumedAt: null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });

    const foundOAuth = await storeFindOAuthTokenByHash(oauthHash);
    assert.ok(foundOAuth);
    assert.equal(foundOAuth.clientId, 'mcp_client_1');

    const rawStoreFiles = fs.readdirSync(path.join(TEMP_DIR, 'platform'));
    for (const file of rawStoreFiles) {
      const content = fs.readFileSync(path.join(TEMP_DIR, 'platform', file), 'utf8');
      assert.equal(content.includes(rawApiToken), false, `${file} must not contain raw API token`);
      assert.equal(content.includes(rawOAuth), false, `${file} must not contain raw OAuth token`);
    }
  });

  it('automatically records revisions and audit entries from dashboard handlers', async () => {
    const aliceHeaders = { 'x-user-id': ALICE.userId, 'x-user-email': ALICE.email };
    const beforeAudit = await listAuditLog(aliceActor, ALICE.username, { limit: 100 });
    assert.equal(beforeAudit.ok, true);
    const startCount = beforeAudit.data.total;

    const saveProfRes = createMockRes();
    await handleSaveProfile(
      makeReq({
        headers: aliceHeaders,
        body: { username: ALICE.username, displayName: 'Dashboard Saved' },
      }),
      saveProfRes
    );
    assert.equal(saveProfRes.state.statusCode, 200);

    const saveBlocksRes = createMockRes();
    await handleSaveBlocks(
      makeReq({
        headers: aliceHeaders,
        body: {
          username: ALICE.username,
          blocks: [
            { id: 'dash_blk_1', kind: 'link', title: 'Dash Link', url: 'https://dash.example.com', position: 0, isActive: true, isArchived: false },
          ],
        },
      }),
      saveBlocksRes
    );
    assert.equal(saveBlocksRes.state.statusCode, 200);

    const patchAppRes = createMockRes();
    await handlePatchAppearance(
      makeReq({
        headers: aliceHeaders,
        body: { username: ALICE.username, patch: { buttons: { shape: 'pill' } } },
      }),
      patchAppRes
    );
    assert.equal(patchAppRes.state.statusCode, 200);

    // Wait briefly for non-blocking revision/audit writes
    await wait(120);

    const afterAudit = await listAuditLog(aliceActor, ALICE.username, { limit: 100 });
    assert.equal(afterAudit.ok, true);
    assert.ok(afterAudit.data.total >= startCount + 3, `expected at least 3 new audit entries, got ${afterAudit.data.total - startCount}`);
    const actions = new Set(afterAudit.data.items.map((e) => e.action));
    assert.ok(actions.has('profile.update'));
    assert.ok(actions.has('blocks.save'));
    assert.ok(actions.has('appearance.update'));
  });
});
