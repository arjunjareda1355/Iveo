import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'iveo-mcp-api-test-'));
process.env.IVEO_DATA_DIR = TEMP_DIR;
process.env.LOCAL_DATA_DIR = TEMP_DIR;
process.env.IVEO_DISABLE_REMOTE_DB = '1';
delete process.env.CLERK_SECRET_KEY;

const { dbSaveProfile } = await import('./azureSql.ts');
const {
  buildOpenApiSpec,
  computePkceS256,
  decryptWebhookSecret,
  encryptWebhookSecret,
  getAuthorizationServerMetadata,
  getProtectedResourceMetadata,
  resetPlatformSchemaCacheForTests,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature,
} = await import('./services/index.ts');
const {
  handleDeveloperNotificationsGet,
  handleDeveloperNotificationsUpdate,
  handleDeveloperTokenCreate,
  handleDeveloperTokenRevoke,
  handleDeveloperTokensList,
  handleDeveloperWebhookCreate,
  handleDeveloperWebhooksList,
  handleMcpClientRevoke,
  handleMcpClientUpdate,
  handleMcpEndpoint,
  handleMcpOverview,
  handleMcpPendingDecide,
  handleMcpPendingList,
  handleOAuthAuthorize,
  handleOAuthClientInfo,
  handleOAuthRegister,
  handleOAuthToken,
  handlePublicApiV1,
} = await import('./platform-handlers.ts');
const { clearClerkActorCacheForTests } = await import('./clerkAuth.ts');
const { safeRedirectPath } = await import('../../src/auth/redirect.ts');
const { validateUsernameServer } = await import('./usernames.ts');
const { validateUsername } = await import('../../src/lib/username-rules.ts');
const { getPlatformSubdomain, getSubdomainFromHostname } = await import('../../src/lib/site.ts');
const { getPlatformSubdomainFromHost, resolveRequestSubdomainEndpoints } = await import('./site.ts');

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
    end() {
      return res;
    },
    get state() {
      return state;
    },
    get headers() {
      return headers;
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
    method: opts.method || 'GET',
    headers: { host: 'iveo.site', ...(opts.headers || {}) },
    query: opts.query || {},
    params: opts.params || {},
    body: opts.body || {},
    protocol: 'https',
  } as any;
}

describe('Phases 3–7: OAuth 2.1, MCP Server, Review Queue, API v1, Webhooks & Notifications', () => {
  const USER = {
    userId: 'user_mcp_alice',
    username: 'mcpalice',
    email: 'mcpalice@example.com',
  };
  const userHeaders = {
    'x-user-id': USER.userId,
    'x-user-email': USER.email,
  };

  before(async () => {
    await dbSaveProfile(
      {
        userId: USER.userId,
        username: USER.username,
        primaryEmail: USER.email,
        displayName: 'MCP Alice',
        bio: 'Testing MCP & API',
        plan: 'free',
        createdAt: '2027-05-01T00:00:00.000Z',
      },
      { allowPrivilegedFields: true }
    );
  });

  after(() => {
    resetPlatformSchemaCacheForTests();
    clearClerkActorCacheForTests();
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  });

  it('publishes valid OAuth 2.1 discovery metadata and rejects insecure dynamic registrations', async () => {
    const asMeta = getAuthorizationServerMetadata('https://iveo.site');
    assert.equal(asMeta.code_challenge_methods_supported[0], 'S256');
    const prMeta = getProtectedResourceMetadata('https://iveo.site');
    assert.equal(prMeta.resource, 'https://iveo.site/mcp');

    const badReg = createMockRes();
    await handleOAuthRegister(
      makeReq({
        method: 'POST',
        body: { client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] },
      }),
      badReg
    );
    assert.equal(badReg.state.statusCode, 400);

    const goodReg = createMockRes();
    await handleOAuthRegister(
      makeReq({
        method: 'POST',
        body: { client_name: 'Claude Desktop', redirect_uris: ['http://127.0.0.1:4321/callback'] },
      }),
      goodReg
    );
    assert.equal(goodReg.state.statusCode, 201);
    assert.ok(goodReg.state.body.client_id);
  });

  it('completes OAuth 2.1 PKCE S256 flow, enforces MCP permissions, queues ask actions, supports approve/reject, and revokes', async () => {
    // 1. Register client
    const regRes = createMockRes();
    await handleOAuthRegister(
      makeReq({
        method: 'POST',
        body: { client_name: 'Cursor', redirect_uris: ['https://cursor.example/oauth/cb'] },
      }),
      regRes
    );
    const clientId = regRes.state.body.client_id;

    // 2. PKCE challenge
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = computePkceS256(verifier);

    // 3. Reject missing/plain PKCE
    const plainRes = createMockRes();
    await handleOAuthAuthorize(
      makeReq({
        method: 'POST',
        headers: userHeaders,
        body: {
          client_id: clientId,
          redirect_uri: 'https://cursor.example/oauth/cb',
          code_challenge: challenge,
          code_challenge_method: 'plain',
        },
      }),
      plainRes
    );
    assert.equal(plainRes.state.statusCode, 400);

    // 4. Approve with profile: allow, blocks: ask, contacts: off
    const authRes = createMockRes();
    await handleOAuthAuthorize(
      makeReq({
        method: 'POST',
        headers: userHeaders,
        body: {
          client_id: clientId,
          client_name: 'Cursor',
          redirect_uri: 'https://cursor.example/oauth/cb',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          permissions: {
            profile: 'allow',
            blocks: 'ask',
            appearance: 'read',
            contacts: 'off',
            analytics: 'read',
          },
        },
      }),
      authRes
    );
    assert.equal(authRes.state.statusCode, 200);
    const code = authRes.state.body.data.code;
    const clientRecordId = authRes.state.body.data.client.id;

    // 5. Wrong verifier rejected
    const badTok = createMockRes();
    await handleOAuthToken(
      makeReq({
        method: 'POST',
        body: {
          grant_type: 'authorization_code',
          code,
          code_verifier: 'wrong-verifier-value',
          redirect_uri: 'https://cursor.example/oauth/cb',
          client_id: clientId,
        },
      }),
      badTok
    );
    assert.equal(badTok.state.statusCode, 400);

    // 6. Exchange code with valid verifier
    const tokRes = createMockRes();
    await handleOAuthToken(
      makeReq({
        method: 'POST',
        body: {
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: 'https://cursor.example/oauth/cb',
          client_id: clientId,
        },
      }),
      tokRes
    );
    assert.equal(tokRes.state.statusCode, 200);
    const accessToken = tokRes.state.body.access_token;
    const refreshToken = tokRes.state.body.refresh_token;
    assert.ok(accessToken.startsWith('iveo_mcp_at_'));

    // 7. Replaying auth code fails
    const replayRes = createMockRes();
    await handleOAuthToken(
      makeReq({
        method: 'POST',
        body: {
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          redirect_uri: 'https://cursor.example/oauth/cb',
          client_id: clientId,
        },
      }),
      replayRes
    );
    assert.equal(replayRes.state.statusCode, 400);

    const mcpHeaders = { authorization: `Bearer ${accessToken}` };

    // 8. MCP initialize
    const initRes = createMockRes();
    await handleMcpEndpoint(
      makeReq({ method: 'POST', headers: mcpHeaders, body: { jsonrpc: '2.0', id: 1, method: 'initialize' } }),
      initRes
    );
    assert.equal(initRes.state.statusCode, 200);
    assert.equal(initRes.state.body.result.serverInfo.name, 'iveo-mcp');

    // 9. tools/list hides contacts (off) and update_appearance (read)
    const listRes = createMockRes();
    await handleMcpEndpoint(
      makeReq({ method: 'POST', headers: mcpHeaders, body: { jsonrpc: '2.0', id: 2, method: 'tools/list' } }),
      listRes
    );
    const toolNames = listRes.state.body.result.tools.map((t: any) => t.name);
    assert.ok(toolNames.includes('update_profile'));
    assert.ok(toolNames.includes('create_block'));
    assert.ok(toolNames.includes('get_appearance'));
    assert.equal(toolNames.includes('list_contacts'), false);
    assert.equal(toolNames.includes('update_appearance'), false);

    // 10. update_profile executes immediately (allow)
    const profCall = createMockRes();
    await handleMcpEndpoint(
      makeReq({
        method: 'POST',
        headers: mcpHeaders,
        body: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'update_profile', arguments: { displayName: 'MCP Updated Alice' } },
        },
      }),
      profCall
    );
    assert.equal(profCall.state.body.result.isError, undefined);
    assert.ok(profCall.state.body.result.content[0].text.includes('MCP Updated Alice'));

    // 11. create_block queues in Review Queue (ask)
    const blkCall = createMockRes();
    await handleMcpEndpoint(
      makeReq({
        method: 'POST',
        headers: mcpHeaders,
        body: {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'create_block', arguments: { kind: 'link', title: 'Queued Link', url: 'https://example.com' } },
        },
      }),
      blkCall
    );
    const blkParsed = JSON.parse(blkCall.state.body.result.content[0].text);
    assert.equal(blkParsed.status, 'pending_review');

    // 12. Approve queued block
    const pendingRes = createMockRes();
    await handleMcpPendingList(makeReq({ headers: userHeaders }), pendingRes);
    assert.equal(pendingRes.state.body.data.length, 1);

    const approveRes = createMockRes();
    await handleMcpPendingDecide(
      makeReq({
        method: 'POST',
        headers: userHeaders,
        params: { id: blkParsed.pendingActionId },
        body: { decision: 'approve' },
      }),
      approveRes
    );
    assert.equal(approveRes.state.statusCode, 200);
    assert.equal(approveRes.state.body.data.action.status, 'approved');
    assert.equal(approveRes.state.body.data.result.title, 'Queued Link');

    // 13. Calling denied tool (list_contacts when off) returns isError
    const deniedCall = createMockRes();
    await handleMcpEndpoint(
      makeReq({
        method: 'POST',
        headers: mcpHeaders,
        body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_contacts', arguments: {} } },
      }),
      deniedCall
    );
    assert.equal(deniedCall.state.body.result.isError, true);

    // 14. Refresh token rotation
    const refreshRes = createMockRes();
    await handleOAuthToken(
      makeReq({
        method: 'POST',
        body: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId },
      }),
      refreshRes
    );
    assert.equal(refreshRes.state.statusCode, 200);
    const newAccessToken = refreshRes.state.body.access_token;

    // 15. Update permissions & revoke client
    const updClient = createMockRes();
    await handleMcpClientUpdate(
      makeReq({
        method: 'PATCH',
        headers: userHeaders,
        params: { id: clientRecordId },
        body: { permissions: { blocks: 'allow' } },
      }),
      updClient
    );
    assert.equal(updClient.state.statusCode, 200);
    assert.equal(updClient.state.body.data.permissions.blocks, 'allow');

    const revRes = createMockRes();
    await handleMcpClientRevoke(
      makeReq({ method: 'POST', headers: userHeaders, params: { id: clientRecordId } }),
      revRes
    );
    assert.equal(revRes.state.statusCode, 200);

    // 16. Revoked client token immediately returns 401
    const afterRev = createMockRes();
    await handleMcpEndpoint(
      makeReq({
        method: 'POST',
        headers: { authorization: `Bearer ${newAccessToken}` },
        body: { jsonrpc: '2.0', id: 6, method: 'tools/list' },
      }),
      afterRev
    );
    assert.equal(afterRev.state.statusCode, 401);
  });

  it('issues scoped API tokens (iveo_pat_...), serves /api/v1/*, enforces scopes, and revokes', async () => {
    const createRes = createMockRes();
    await handleDeveloperTokenCreate(
      makeReq({
        method: 'POST',
        headers: userHeaders,
        body: { name: 'Read Only', scopes: ['profile:read', 'blocks:read'], expiresInDays: 30 },
      }),
      createRes
    );
    assert.equal(createRes.state.statusCode, 201);
    const secret = createRes.state.body.data.secret;
    const tokenId = createRes.state.body.data.token.id;
    assert.ok(secret.startsWith('iveo_pat_'));

    const listRes = createMockRes();
    await handleDeveloperTokensList(makeReq({ headers: userHeaders }), listRes);
    assert.equal(listRes.state.body.data.length, 1);
    assert.equal('tokenHash' in listRes.state.body.data[0], false);

    // Allowed GET /api/v1/blocks
    const blocksRes = createMockRes();
    await handlePublicApiV1(
      makeReq({
        method: 'GET',
        headers: { authorization: `Bearer ${secret}` },
        params: { subpath: 'blocks' },
      }),
      blocksRes
    );
    assert.equal(blocksRes.state.statusCode, 200);
    assert.equal(blocksRes.state.body.data.length, 1);

    // Forbidden POST /api/v1/blocks (missing blocks:write)
    const forbidRes = createMockRes();
    await handlePublicApiV1(
      makeReq({
        method: 'POST',
        headers: { authorization: `Bearer ${secret}` },
        params: { subpath: 'blocks' },
        body: { kind: 'link', title: 'Should Fail', url: 'https://example.com' },
      }),
      forbidRes
    );
    assert.equal(forbidRes.state.statusCode, 403);
    assert.equal(forbidRes.state.body.error, 'insufficient_scope');

    // Revoke token -> immediate 401
    const revokeRes = createMockRes();
    await handleDeveloperTokenRevoke(
      makeReq({ method: 'DELETE', headers: userHeaders, params: { id: tokenId } }),
      revokeRes
    );
    assert.equal(revokeRes.state.statusCode, 200);

    const afterRev = createMockRes();
    await handlePublicApiV1(
      makeReq({
        method: 'GET',
        headers: { authorization: `Bearer ${secret}` },
        params: { subpath: 'profile' },
      }),
      afterRev
    );
    assert.equal(afterRev.state.statusCode, 401);
  });

  it('protects webhooks against SSRF, encrypts secrets, verifies HMAC signatures, and updates notification prefs', async () => {
    // SSRF checks
    assert.equal(validateWebhookUrl('https://hooks.example.com/iveo').ok, true);
    assert.equal(validateWebhookUrl('http://hooks.example.com/iveo').ok, false);
    assert.equal(validateWebhookUrl('https://127.0.0.1/hook').ok, false);
    assert.equal(validateWebhookUrl('https://169.254.169.254/latest/meta-data').ok, false);
    assert.equal(validateWebhookUrl('https://10.0.0.5/internal').ok, false);
    assert.equal(validateWebhookUrl('https://localhost:3000/hook').ok, false);

    // Encryption & HMAC round-trip
    const raw = 'whsec_test_secret_abc';
    const enc = encryptWebhookSecret(raw);
    assert.notEqual(enc, raw);
    assert.equal(decryptWebhookSecret(enc), raw);

    const body = '{"id":"evt_1","type":"block.created"}';
    const ts = '1700000000';
    const sig = signWebhookPayload(body, ts, raw);
    assert.equal(verifyWebhookSignature(body, ts, raw, sig), true);
    assert.equal(verifyWebhookSignature(body + 'x', ts, raw, sig), false);

    // Create webhook & ensure secret omitted from list
    const whRes = createMockRes();
    await handleDeveloperWebhookCreate(
      makeReq({
        method: 'POST',
        headers: userHeaders,
        body: { url: 'https://hooks.example.com/iveo', events: ['block.created'] },
      }),
      whRes
    );
    assert.equal(whRes.state.statusCode, 201);
    assert.ok(whRes.state.body.data.signingSecret.startsWith('whsec_'));

    const whList = createMockRes();
    await handleDeveloperWebhooksList(makeReq({ headers: userHeaders }), whList);
    assert.equal(whList.state.body.data.length, 1);
    assert.equal('secretCiphertext' in whList.state.body.data[0], false);

    // Notification prefs
    const npUpd = createMockRes();
    await handleDeveloperNotificationsUpdate(
      makeReq({
        method: 'PATCH',
        headers: userHeaders,
        body: { digestFrequency: 'weekly', notifyPendingApprovals: true },
      }),
      npUpd
    );
    assert.equal(npUpd.state.statusCode, 200);
    assert.equal(npUpd.state.body.data.digestFrequency, 'weekly');

    const npGet = createMockRes();
    await handleDeveloperNotificationsGet(makeReq({ headers: userHeaders }), npGet);
    assert.equal(npGet.state.body.data.digestFrequency, 'weekly');

    // OpenAPI spec & overview
    const spec = buildOpenApiSpec('https://iveo.site');
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.paths['/blocks']);
    assert.ok(spec.paths['/webhooks']);

    const ovRes = createMockRes();
    await handleMcpOverview(makeReq({ headers: userHeaders }), ovRes);
    assert.equal(ovRes.state.statusCode, 200);
    assert.equal(ovRes.state.body.data.webhookCount, 1);
  });

  it('supports stateless HMAC-signed site-owned OAuth 2.1 across cold lambdas, rejects tampering, negotiates MCP version, and preserves long consent redirects', async () => {
    const prevKey = process.env.IVEO_OAUTH_SIGNING_KEY;
    process.env.IVEO_OAUTH_SIGNING_KEY = 'test-signing-key-for-stateless-oauth-check';
    try {
      // 1. Register client
      const regRes = createMockRes();
      await handleOAuthRegister(
        makeReq({
          method: 'POST',
          body: { client_name: 'Claude Web', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] },
        }),
        regRes
      );
      assert.equal(regRes.state.statusCode, 201);
      const clientId = regRes.state.body.client_id;
      assert.ok(clientId.startsWith('iveo_cli_'));
      assert.ok(clientId.includes('.'));

      // 2. Simulate brand-new serverless lambda (clear in-memory cache + disk file)
      resetPlatformSchemaCacheForTests();
      const regFile = path.join(TEMP_DIR, 'platform', 'oauth_registered_apps.json');
      if (fs.existsSync(regFile)) fs.unlinkSync(regFile);

      // 3. Valid client_id + matching redirect_uri resolves statelessly
      const infoOk = createMockRes();
      await handleOAuthClientInfo(
        makeReq({
          query: { client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' },
        }),
        infoOk
      );
      assert.equal(infoOk.state.statusCode, 200);
      assert.equal(infoOk.state.body.data.clientName, 'Claude Web');
      assert.equal(infoOk.state.body.data.registered, true);

      // 4. Mismatched redirect_uri rejected
      const infoBadUri = createMockRes();
      await handleOAuthClientInfo(
        makeReq({
          query: { client_id: clientId, redirect_uri: 'https://evil.example/cb' },
        }),
        infoBadUri
      );
      assert.equal(infoBadUri.state.statusCode, 400);
      assert.equal(infoBadUri.state.body.error, 'invalid_redirect_uri');

      // 5. Tampered signed client_id rejected
      const infoTampered = createMockRes();
      await handleOAuthClientInfo(
        makeReq({
          query: { client_id: `${clientId}x`, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' },
        }),
        infoTampered
      );
      assert.equal(infoTampered.state.statusCode, 400);
      assert.equal(infoTampered.state.body.error, 'invalid_client');

      // 6. Authorize -> clear lambda state -> exchange -> call /mcp with negotiated protocolVersion
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = computePkceS256(verifier);
      const authRes = createMockRes();
      await handleOAuthAuthorize(
        makeReq({
          method: 'POST',
          headers: userHeaders,
          body: {
            client_id: clientId,
            redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            permissions: { profile: 'read', blocks: 'read', appearance: 'off' },
          },
        }),
        authRes
      );
      assert.equal(authRes.state.statusCode, 200);
      const code = authRes.state.body.data.code;
      assert.ok(code.startsWith('iveo_code_') && code.includes('.'));

      // Wipe disk & memory to simulate cross-lambda cold start
      resetPlatformSchemaCacheForTests();
      for (const f of ['oauth_tokens_store.json', 'mcp_clients.json', 'oauth_registered_apps.json']) {
        const p = path.join(TEMP_DIR, 'platform', f);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }

      const tokRes = createMockRes();
      await handleOAuthToken(
        makeReq({
          method: 'POST',
          body: {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
            client_id: clientId,
          },
        }),
        tokRes
      );
      assert.equal(tokRes.state.statusCode, 200);
      const accessToken = tokRes.state.body.access_token;
      assert.ok(accessToken.startsWith('iveo_mcp_at_') && accessToken.includes('.'));

      // Tampered access token rejected
      const badBearer = createMockRes();
      await handleMcpEndpoint(
        makeReq({
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken.slice(0, -1)}Z` },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        }),
        badBearer
      );
      assert.equal(badBearer.state.statusCode, 401);

      // Negotiate 2025-11-25 protocolVersion
      const initRes = createMockRes();
      await handleMcpEndpoint(
        makeReq({
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}` },
          body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        }),
        initRes
      );
      assert.equal(initRes.state.statusCode, 200);
      assert.equal(initRes.state.body.result.protocolVersion, '2025-11-25');

      // Notifications return 202
      const notifRes = createMockRes();
      await handleMcpEndpoint(
        makeReq({
          method: 'POST',
          headers: { authorization: `Bearer ${accessToken}` },
          body: { jsonrpc: '2.0', method: 'notifications/initialized' },
        }),
        notifRes
      );
      assert.equal(notifRes.state.statusCode, 202);

      // DELETE /mcp returns 204
      const delRes = createMockRes();
      await handleMcpEndpoint(makeReq({ method: 'DELETE' }), delRes);
      assert.equal(delRes.state.statusCode, 204);

      // Long OAuth consent redirect URL (> 512 chars) survives /login redirect validation
      const longConsentUrl = `/oauth/consent?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=${challenge}&code_challenge_method=S256&scope=${encodeURIComponent('mcp:read mcp:write offline_access')}&state=${'s'.repeat(280)}`;
      assert.ok(longConsentUrl.length > 512);
      assert.equal(safeRedirectPath(longConsentUrl), longConsentUrl);
      assert.equal(safeRedirectPath('https://evil.example/oauth/consent'), null);
      assert.equal(safeRedirectPath(`/oauth/consent?x=${'a'.repeat(2100)}`), null);
    } finally {
      if (prevKey === undefined) delete process.env.IVEO_OAUTH_SIGNING_KEY;
      else process.env.IVEO_OAUTH_SIGNING_KEY = prevKey;
    }
  });

  it('configures mcp/api/profile/auth subdomains, reserves profile handles, sets API v1 CORS, and handles unsigned public iveo_cli_ only without secrets', async () => {
    // 1. Reserved handle protection
    assert.equal(validateUsername('profile').ok, false);
    assert.equal(validateUsername('profiles').ok, false);
    assert.equal(validateUsernameServer('profile').ok, false);
    assert.equal(validateUsernameServer('profiles').ok, false);
    assert.equal(getSubdomainFromHostname('profile.iveo.site'), null);
    assert.equal(getSubdomainFromHostname('mcp.iveo.site'), null);
    assert.equal(getSubdomainFromHostname('api.iveo.site'), null);
    assert.equal(getSubdomainFromHostname('auth.iveo.site'), null);

    // 2. Platform subdomain detection (prod & localhost)
    assert.equal(getPlatformSubdomain('mcp.iveo.site'), 'mcp');
    assert.equal(getPlatformSubdomain('api.iveo.site'), 'api');
    assert.equal(getPlatformSubdomain('profile.iveo.site'), 'profile');
    assert.equal(getPlatformSubdomain('auth.iveo.site'), 'auth');
    assert.equal(getPlatformSubdomain('mcp.localhost:3000'), 'mcp');
    assert.equal(getPlatformSubdomain('arjun.iveo.site'), null);
    assert.equal(getPlatformSubdomainFromHost('api.iveo.site'), 'api');

    // 3. Overview & OpenAPI return subdomain canonical URLs on iveo.site
    const endpoints = resolveRequestSubdomainEndpoints(makeReq({ headers: { host: 'iveo.site' } }));
    assert.equal(endpoints.mcpUrl, 'https://mcp.iveo.site/mcp');
    assert.equal(endpoints.apiBaseUrl, 'https://api.iveo.site/v1');
    assert.equal(endpoints.openApiUrl, 'https://api.iveo.site/openapi.json');

    const ovRes = createMockRes();
    await handleMcpOverview(makeReq({ headers: { ...userHeaders, host: 'iveo.site' } }), ovRes);
    assert.equal(ovRes.state.statusCode, 200);
    assert.equal(ovRes.state.body.data.mcpUrl, 'https://mcp.iveo.site/mcp');
    assert.equal(ovRes.state.body.data.apiBaseUrl, 'https://api.iveo.site/v1');

    const apiSpec = buildOpenApiSpec('https://api.iveo.site');
    assert.equal(apiSpec.servers[0].url, 'https://api.iveo.site/v1');

    // 4. API v1 OPTIONS preflight & CORS headers
    const preRes = createMockRes();
    await handlePublicApiV1(makeReq({ method: 'OPTIONS', headers: { host: 'api.iveo.site' }, params: { subpath: 'blocks' } }), preRes);
    assert.equal(preRes.state.statusCode, 204);
    assert.equal(preRes.headers['access-control-allow-origin'], '*');

    // 5. Cross-subdomain redirects allowed for *.iveo.site, rejected for untrusted hosts
    assert.equal(
      safeRedirectPath('https://mcp.iveo.site/oauth/consent?client_id=abc'),
      'https://mcp.iveo.site/oauth/consent?client_id=abc'
    );
    assert.equal(safeRedirectPath('https://profile.iveo.site/'), 'https://profile.iveo.site/');
    assert.equal(safeRedirectPath('https://evil.example/oauth/consent'), null);
    assert.equal(safeRedirectPath('https://auth.iveo.site/login'), null);

    // 6. Cross-lambda iveo_cli_ resolution works even when all secret env vars are unset in cold lambda
    const savedSecrets: Record<string, string | undefined> = {};
    const secretKeys = [
      'IVEO_OAUTH_SIGNING_KEY',
      'TOKEN_ENCRYPTION_KEY',
      'INTEGRATIONS_ENCRYPTION_KEY',
      'CLERK_SECRET_KEY',
      'CLERK_WEBHOOK_SIGNING_SECRET',
      'IVEO_WEBHOOK_SECRET_KEY',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
      'AZURE_CLIENT_SECRET',
      'AZURE_SQL_PASSWORD',
      'SUPABASE_SECRET_KEY',
      'GOOGLE_CLIENT_SECRET',
    ];
    for (const k of secretKeys) {
      savedSecrets[k] = process.env[k];
      delete process.env[k];
    }
    try {
      const samplePayload = Buffer.from(
        JSON.stringify({
          typ: 'cli',
          n: 'Claude',
          r: ['https://claude.ai/api/mcp/auth_callback'],
          t: 1798314194,
        }),
        'utf8'
      ).toString('base64url');
      const differentLambdaClientId = `iveo_cli_${samplePayload}.sigfromlambda1`;
      const cliOk = createMockRes();
      await handleOAuthClientInfo(
        makeReq({
          query: {
            client_id: differentLambdaClientId,
            redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
          },
        }),
        cliOk
      );
      assert.equal(cliOk.state.statusCode, 200);
      assert.equal(cliOk.state.body.data.clientName, 'Claude');
    } finally {
      for (const k of secretKeys) {
        if (savedSecrets[k] !== undefined) process.env[k] = savedSecrets[k];
      }
    }
  });
});
