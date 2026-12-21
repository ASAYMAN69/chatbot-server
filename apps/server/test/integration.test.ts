import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { APP_VERSION, REQUIRED_SCHEMA_VERSION } from '@chatbot/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { ensureAdminUser } from '../src/auth/bootstrap.js';
import {
  computeEncryptionKeyFingerprint,
  decryptSecret,
  encryptSecret,
} from '../src/auth/crypto.js';
import { verifyStaticEncryptionKey } from '../src/auth/encryption-guard.js';
import { config } from '../src/config.js';
import { runMigrations } from '../src/db/migrate.js';
import { closePool, query } from '../src/db/pool.js';
import { invalidatePricingCache } from '../src/gateway/pricing.js';
import {
  checkDatabaseHealth,
  checkUpstreamGatewayHealth,
} from '../src/startup/preflight.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface RecordedUpstreamCall {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown> | null;
}

const MOCK_UPSTREAM_KEY = 'mock-upstream-secret-key';

describe('API Gateway + Admin CRM integration', () => {
  let mockServer: http.Server;
  let mockUrl = '';
  let app: FastifyInstance;
  let appUrl = '';
  let adminCookie = '';

  const upstreamCalls: RecordedUpstreamCall[] = [];
  const createdKeyIds: string[] = [];
  const createdRequestIds: string[] = [];
  const createdSessionIds: string[] = [];
  const createdExternalUserIds: string[] = [];
  const testTag = `itest-${Date.now()}`;
  let originalPricing: {
    default_input_cost_per_token: string | number;
    default_output_cost_per_token: string | number;
  } | null = null;

  before(async () => {
    await runMigrations();
    await verifyStaticEncryptionKey(config);
    await ensureAdminUser(config);

    const pricingRes = await query<{
      default_input_cost_per_token: string | number;
      default_output_cost_per_token: string | number;
    }>(
      'SELECT default_input_cost_per_token, default_output_cost_per_token FROM pricing_settings WHERE id = 1 LIMIT 1',
    );
    originalPricing = pricingRes.rows[0] ?? null;

    mockServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody: Record<string, unknown> | null = null;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }

      upstreamCalls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: parsedBody,
      });

      if (req.method === 'GET' && req.url === '/v1/models') {
        if (req.headers['x-api-key'] !== MOCK_UPSTREAM_KEY) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: { type: 'authentication_error', message: 'Invalid upstream key' },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'claude-sonnet-4-5', type: 'model', display_name: 'Claude Sonnet 4.5' },
              { id: 'claude-haiku-4-5', type: 'model', display_name: 'Claude Haiku 4.5' },
            ],
            has_more: false,
            first_id: 'claude-sonnet-4-5',
            last_id: 'claude-haiku-4-5',
          }),
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/messages') {
        const model = typeof parsedBody?.model === 'string' ? parsedBody.model : 'claude-sonnet-4-5';
        const isStream = parsedBody?.stream === true;

        if (isStream) {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          const sendEvent = (event: string, data: unknown) => {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          };
          sendEvent('message_start', {
            type: 'message_start',
            message: {
              id: 'msg_stream_test',
              type: 'message',
              role: 'assistant',
              model,
              content: [],
              usage: { input_tokens: 18, output_tokens: 0 },
            },
          });
          sendEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          });
          sendEvent('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Hello ' },
          });
          await new Promise((r) => setTimeout(r, 15));
          sendEvent('content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'streaming world!' },
          });
          sendEvent('content_block_stop', { type: 'content_block_stop', index: 0 });
          sendEvent('message_delta', {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 7 },
          });
          sendEvent('message_stop', { type: 'message_stop' });
          res.end();
          return;
        }

        const msgCount = Array.isArray(parsedBody?.messages) ? parsedBody.messages.length : 0;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: `msg_test_${upstreamCalls.length}`,
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: `Mock reply (messages=${msgCount})` }],
            stop_reason: 'end_turn',
            usage: {
              input_tokens: 12 + msgCount,
              output_tokens: 9,
            },
          }),
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not found' } }));
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => resolve());
    });
    const mockAddr = mockServer.address();
    assert.ok(mockAddr && typeof mockAddr !== 'string');
    mockUrl = `http://127.0.0.1:${mockAddr.port}`;

    app = await buildApp({
      upstreamBaseUrl: mockUrl,
      upstreamApiKey: MOCK_UPSTREAM_KEY,
      logger: false,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const appAddr = app.server.address();
    assert.ok(appAddr && typeof appAddr !== 'string');
    appUrl = `http://127.0.0.1:${appAddr.port}`;
  });

  after(async () => {
    try {
      // Logout test admin session if created
      if (adminCookie) {
        await fetch(`${appUrl}/api/admin/auth/logout`, {
          method: 'POST',
          headers: { cookie: adminCookie },
        }).catch(() => undefined);
      }

      // Clean up all test rows from Neon Postgres
      if (createdRequestIds.length > 0) {
        await query('DELETE FROM api_requests WHERE id = ANY($1::uuid[])', [createdRequestIds]);
      }
      if (createdKeyIds.length > 0) {
        await query('DELETE FROM api_requests WHERE api_key_id = ANY($1::uuid[])', [createdKeyIds]);
        await query('DELETE FROM api_keys WHERE id = ANY($1::uuid[])', [createdKeyIds]);
      }
      await query('DELETE FROM api_requests WHERE api_key_name_snapshot LIKE $1', [`${testTag}%`]);
      if (createdSessionIds.length > 0) {
        await query('DELETE FROM conversations WHERE external_session_id = ANY($1::text[])', [
          createdSessionIds,
        ]);
      }
      if (createdExternalUserIds.length > 0) {
        await query('DELETE FROM end_users WHERE external_user_id = ANY($1::text[])', [
          createdExternalUserIds,
        ]);
      }

      if (originalPricing) {
        await query(
          `UPDATE pricing_settings
           SET default_input_cost_per_token = $1,
               default_output_cost_per_token = $2,
               updated_at = now()
           WHERE id = 1`,
          [
            originalPricing.default_input_cost_per_token,
            originalPricing.default_output_cost_per_token,
          ],
        );
        invalidatePricingCache();
      }
    } finally {
      await app?.close();
      await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
      await closePool();
    }
  });

  let primaryKeyId = '';
  let primarySecretKey = '';
  let chatConversationId = '';
  let primaryEndUserDbId = '';
  let primaryConversationDbId = '';
  let sampleLogId = '';

  it('1. rejects unauthenticated admin requests with 401', async () => {
    const [keysRes, overviewRes] = await Promise.all([
      fetch(`${appUrl}/api/admin/keys`),
      fetch(`${appUrl}/api/admin/overview`),
    ]);
    assert.equal(keysRes.status, 401);
    assert.equal(overviewRes.status, 401);
  });

  it('2. rejects wrong password and logs in with valid .env credentials', async () => {
    const badRes = await fetch(`${appUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'definitely-wrong-password' }),
    });
    assert.equal(badRes.status, 401);

    const goodRes = await fetch(`${appUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: config.adminPassword }),
    });
    assert.equal(goodRes.status, 200);
    const setCookie = goodRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('cg_admin_session='));
    adminCookie = setCookie.split(';')[0] ?? '';

    const data = (await goodRes.json()) as { admin: { id: string; username: string } };
    assert.equal(data.admin.username, 'admin');
  });

  it('3. creates API key, reveals matching secret, pauses (403), and resumes (live)', async () => {
    const createRes = await fetch(`${appUrl}/api/admin/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-primary`,
        customerName: 'Integration Test Corp',
        defaultModel: 'claude-sonnet-4-5',
        allowedModels: ['claude-sonnet-4-5'],
        systemPrompt: 'Always be concise.',
        enforceSystemPrompt: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { key: { id: string; status: string }; secretKey: string };
    assert.ok(created.secretKey.startsWith('pk_live_'));
    primaryKeyId = created.key.id;
    primarySecretKey = created.secretKey;
    createdKeyIds.push(primaryKeyId);

    const revealRes = await fetch(`${appUrl}/api/admin/keys/${primaryKeyId}/reveal`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    });
    assert.equal(revealRes.status, 200);
    const revealed = (await revealRes.json()) as { secretKey: string };
    assert.equal(revealed.secretKey, primarySecretKey);

    const pauseRes = await fetch(`${appUrl}/api/admin/keys/${primaryKeyId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ status: 'paused' }),
    });
    assert.equal(pauseRes.status, 200);

    const pausedCall = await fetch(`${appUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': primarySecretKey,
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'Hello while paused' }],
      }),
    });
    assert.equal(pausedCall.status, 403);

    const resumeRes = await fetch(`${appUrl}/api/admin/keys/${primaryKeyId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ status: 'live' }),
    });
    assert.equal(resumeRes.status, 200);
  });

  it('4. proxies non-streaming /v1/messages with upstream key and logs CRM data', async () => {
    const extUserId = `${testTag}-user-1`;
    const extSessionId = `${testTag}-sess-1`;
    createdExternalUserIds.push(extUserId);
    createdSessionIds.push(extSessionId);

    const beforeCount = upstreamCalls.length;
    const res = await fetch(`${appUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': primarySecretKey,
        'x-user-id': extUserId,
        'x-user-name': 'Alice Tester',
        'x-user-email': 'alice@example.com',
        'x-session-id': extSessionId,
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 128,
        system: 'Caller instruction',
        messages: [{ role: 'user', content: 'Hi from non-streaming test' }],
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      content: Array<{ text: string }>;
      usage: { input_tokens: number; output_tokens: number };
    };
    assert.equal(body.content[0]?.text, 'Mock reply (messages=1)');

    const upstreamCall = upstreamCalls[beforeCount];
    assert.ok(upstreamCall);
    assert.equal(upstreamCall.headers['x-api-key'], MOCK_UPSTREAM_KEY);
    assert.notEqual(upstreamCall.headers['x-api-key'], primarySecretKey);
    assert.equal(upstreamCall.body?.system, 'Always be concise.\n\nCaller instruction');

    const dbRes = await query<{
      id: string;
      conversation_id: string;
      end_user_id: string;
      input_tokens: number;
      output_tokens: number;
      output_text_preview: string;
    }>(
      `SELECT id, conversation_id, end_user_id, input_tokens, output_tokens, output_text_preview
       FROM api_requests
       WHERE api_key_id = $1 AND stream = false
       ORDER BY created_at DESC LIMIT 1`,
      [primaryKeyId],
    );
    const logRow = dbRes.rows[0];
    assert.ok(logRow);
    createdRequestIds.push(logRow.id);
    sampleLogId = logRow.id;
    primaryConversationDbId = logRow.conversation_id;
    primaryEndUserDbId = logRow.end_user_id;
    assert.ok(logRow.conversation_id);
    assert.ok(logRow.end_user_id);
    assert.equal(logRow.input_tokens, 13);
    assert.equal(logRow.output_tokens, 9);
    assert.ok(logRow.output_text_preview.includes('Mock reply'));
  });

  it('5. streams SSE from /v1/messages and logs reassembled assistant output', async () => {
    const res = await fetch(`${appUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${primarySecretKey}`,
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 128,
        stream: true,
        messages: [{ role: 'user', content: 'Stream please' }],
      }),
    });
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('content-type') ?? '').includes('text/event-stream'));
    const sseText = await res.text();
    assert.ok(sseText.includes('Hello '));
    assert.ok(sseText.includes('streaming world!'));

    const dbRes = await query<{
      id: string;
      output_text_preview: string;
      input_tokens: number;
      output_tokens: number;
      stream: boolean;
    }>(
      `SELECT id, output_text_preview, input_tokens, output_tokens, stream
       FROM api_requests
       WHERE api_key_id = $1 AND stream = true
       ORDER BY created_at DESC LIMIT 1`,
      [primaryKeyId],
    );
    const logRow = dbRes.rows[0];
    assert.ok(logRow);
    createdRequestIds.push(logRow.id);
    assert.equal(logRow.stream, true);
    assert.equal(logRow.output_text_preview, 'Hello streaming world!');
    assert.equal(logRow.input_tokens, 18);
    assert.equal(logRow.output_tokens, 7);
  });

  it('6. /v1/chat persists conversation and reloads turn 1 history on turn 2', async () => {
    const extUserId = `${testTag}-chat-user`;
    createdExternalUserIds.push(extUserId);

    const turn1Res = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': primarySecretKey },
      body: JSON.stringify({
        message: 'First turn question',
        user: { id: extUserId, name: 'Bob Chat' },
      }),
    });
    assert.equal(turn1Res.status, 200);
    const turn1 = (await turn1Res.json()) as {
      conversation_id: string;
      request_id: string;
      reply: string;
    };
    assert.ok(turn1.conversation_id);
    chatConversationId = turn1.conversation_id;
    createdSessionIds.push(chatConversationId);
    createdRequestIds.push(turn1.request_id);

    const callIndexBeforeTurn2 = upstreamCalls.length;
    const turn2Res = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': primarySecretKey },
      body: JSON.stringify({
        conversation_id: chatConversationId,
        message: 'Second turn follow-up',
      }),
    });
    assert.equal(turn2Res.status, 200);
    const turn2 = (await turn2Res.json()) as {
      conversation_id: string;
      request_id: string;
      reply: string;
    };
    assert.equal(turn2.conversation_id, chatConversationId);
    createdRequestIds.push(turn2.request_id);
    assert.equal(turn2.reply, 'Mock reply (messages=3)');

    const turn2Upstream = upstreamCalls[callIndexBeforeTurn2];
    assert.ok(turn2Upstream);
    const sentMessages = turn2Upstream.body?.messages as Array<{ role: string; content: string }>;
    assert.equal(sentMessages.length, 3);
    assert.deepEqual(sentMessages[0], { role: 'user', content: 'First turn question' });
    assert.deepEqual(sentMessages[1], { role: 'assistant', content: 'Mock reply (messages=1)' });
    assert.deepEqual(sentMessages[2], { role: 'user', content: 'Second turn follow-up' });
  });

  it('7. enforces RPM limit with 429 on 3rd request', async () => {
    const createRes = await fetch(`${appUrl}/api/admin/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ name: `${testTag}-rpm`, rpmLimit: 2 }),
    });
    assert.equal(createRes.status, 201);
    const { key, secretKey } = (await createRes.json()) as {
      key: { id: string };
      secretKey: string;
    };
    createdKeyIds.push(key.id);

    const models1 = await fetch(`${appUrl}/v1/models`, { headers: { 'x-api-key': secretKey } });
    const models2 = await fetch(`${appUrl}/v1/models`, { headers: { 'x-api-key': secretKey } });
    const models3 = await fetch(`${appUrl}/v1/models`, { headers: { 'x-api-key': secretKey } });

    assert.equal(models1.status, 200);
    assert.equal(models2.status, 200);
    assert.equal(models3.status, 429);
    assert.ok(models3.headers.get('retry-after'));
  });

  it('8. admin CRM endpoints return accurate aggregated data', async () => {
    const [overviewRes, logsRes, logDetailRes, convsRes, convDetailRes, usersRes, userDetailRes] =
      await Promise.all([
        fetch(`${appUrl}/api/admin/overview`, { headers: { cookie: adminCookie } }),
        fetch(`${appUrl}/api/admin/logs?apiKeyId=${primaryKeyId}`, {
          headers: { cookie: adminCookie },
        }),
        fetch(`${appUrl}/api/admin/logs/${sampleLogId}`, { headers: { cookie: adminCookie } }),
        fetch(`${appUrl}/api/admin/conversations?apiKeyId=${primaryKeyId}`, {
          headers: { cookie: adminCookie },
        }),
        fetch(`${appUrl}/api/admin/conversations/${primaryConversationDbId}`, {
          headers: { cookie: adminCookie },
        }),
        fetch(`${appUrl}/api/admin/users?apiKeyId=${primaryKeyId}`, {
          headers: { cookie: adminCookie },
        }),
        fetch(`${appUrl}/api/admin/users/${primaryEndUserDbId}`, {
          headers: { cookie: adminCookie },
        }),
      ]);

    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      dailySeries: unknown[];
      kpis: { totalRequests: number };
    };
    assert.equal(overview.dailySeries.length, 7);
    assert.ok(overview.kpis.totalRequests >= 4);

    assert.equal(logsRes.status, 200);
    const logs = (await logsRes.json()) as { total: number; items: unknown[] };
    assert.ok(logs.total >= 4);

    assert.equal(logDetailRes.status, 200);
    const logDetail = (await logDetailRes.json()) as { log: { id: string } };
    assert.equal(logDetail.log.id, sampleLogId);

    assert.equal(convsRes.status, 200);
    const convs = (await convsRes.json()) as { total: number };
    assert.ok(convs.total >= 2);

    assert.equal(convDetailRes.status, 200);
    const convDetail = (await convDetailRes.json()) as { requests: unknown[] };
    assert.ok(convDetail.requests.length >= 1);

    assert.equal(usersRes.status, 200);
    const users = (await usersRes.json()) as { total: number };
    assert.ok(users.total >= 2);

    assert.equal(userDetailRes.status, 200);
    const userDetail = (await userDetailRes.json()) as {
      user: { id: string };
      conversations: unknown[];
    };
    assert.equal(userDetail.user.id, primaryEndUserDbId);
    assert.ok(userDetail.conversations.length >= 1);
  });

  it('9. deleting key invalidates cache immediately while preserving historical api_requests', async () => {
    const delRes = await fetch(`${appUrl}/api/admin/keys/${primaryKeyId}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie },
    });
    assert.equal(delRes.status, 200);

    const postDeleteCall = await fetch(`${appUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': primarySecretKey },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5',
        max_tokens: 32,
        messages: [{ role: 'user', content: 'After delete' }],
      }),
    });
    assert.equal(postDeleteCall.status, 401);

    const logRes = await fetch(`${appUrl}/api/admin/logs/${sampleLogId}`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(logRes.status, 200);
    const logData = (await logRes.json()) as {
      log: { apiKeyId: string | null; apiKeyName: string };
    };
    assert.equal(logData.log.apiKeyId, null);
    assert.equal(logData.log.apiKeyName, `${testTag}-primary`);
  });

  it('10. GET /healthz returns appVersion and schemaVersion', async () => {
    const res = await fetch(`${appUrl}/healthz`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      db: string;
      appVersion: string;
      schemaVersion: number;
    };
    assert.equal(body.ok, true);
    assert.equal(body.db, 'connected');
    assert.equal(body.appVersion, APP_VERSION);
    assert.equal(body.schemaVersion, REQUIRED_SCHEMA_VERSION);
  });

  it('11. system_metadata and schema_migrations checksums match disk files', async () => {
    const metaRes = await query<{
      schema_version: number;
      app_version: string;
      encryption_key_fingerprint: string;
    }>(
      'SELECT schema_version, app_version, encryption_key_fingerprint FROM system_metadata WHERE id = 1 LIMIT 1',
    );
    const meta = metaRes.rows[0];
    assert.ok(meta);
    assert.equal(meta.schema_version, REQUIRED_SCHEMA_VERSION);
    assert.equal(meta.app_version, APP_VERSION);
    assert.equal(
      meta.encryption_key_fingerprint,
      computeEncryptionKeyFingerprint(config.encryptionKey),
    );

    const migRes = await query<{
      name: string;
      schema_version: number | null;
      app_version: string | null;
      checksum: string | null;
    }>('SELECT name, schema_version, app_version, checksum FROM schema_migrations');
    assert.ok(migRes.rows.length >= 2);

    const migrationsDir = path.resolve(__dirname, '../src/db/migrations');
    for (const row of migRes.rows) {
      assert.ok(row.schema_version !== null);
      assert.ok(row.app_version);
      assert.ok(row.checksum);
      const sql = fs.readFileSync(path.join(migrationsDir, row.name), 'utf8');
      const expectedChecksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
      assert.equal(row.checksum, expectedChecksum);
    }
  });

  it('12. decryptSecret supports legacy 3-part and v1 HKDF 4-part formats; encryption guard rejects wrong key', async () => {
    const plaintext = 'pk_live_crypto_roundtrip_test_value';

    // Versioned 4-part HKDF ciphertext
    const versionedCt = encryptSecret(plaintext, config.encryptionKey, config.encryptionKeyId);
    assert.equal(versionedCt.split(':').length, 4);
    assert.ok(versionedCt.startsWith(`${config.encryptionKeyId}:`));
    assert.equal(decryptSecret(versionedCt, config.encryptionKey), plaintext);

    // Legacy 3-part raw-key ciphertext
    const rawKey = Buffer.from(config.encryptionKey, 'hex');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', rawKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const legacyCt = `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
    assert.equal(legacyCt.split(':').length, 3);
    assert.equal(decryptSecret(legacyCt, config.encryptionKey), plaintext);

    // Valid key passes guard
    await verifyStaticEncryptionKey(config);

    // Mismatched key throws fatal error
    const wrongKey = crypto.randomBytes(32).toString('hex');
    await assert.rejects(
      () => verifyStaticEncryptionKey({ ...config, encryptionKey: wrongKey }),
      /ENCRYPTION_KEY mismatch/,
    );
  });

  it('13. pricing settings, custom key override, key portal endpoints, and auth separation', async () => {
    // Update global pricing to easy-to-verify rates
    const globalInputRate = 0.00001; // $10 / 1M
    const globalOutputRate = 0.00002; // $20 / 1M
    const patchPricingRes = await fetch(`${appUrl}/api/admin/settings/pricing`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        defaultInputCostPerToken: globalInputRate,
        defaultOutputCostPerToken: globalOutputRate,
      }),
    });
    assert.equal(patchPricingRes.status, 200);
    const patchedPricing = (await patchPricingRes.json()) as {
      pricing: { defaultInputCostPerToken: number; defaultOutputCostPerToken: number };
    };
    assert.equal(patchedPricing.pricing.defaultInputCostPerToken, globalInputRate);
    assert.equal(patchedPricing.pricing.defaultOutputCostPerToken, globalOutputRate);

    // Verify GET /api/admin/settings never exposes raw ENCRYPTION_KEY
    const settingsRes = await fetch(`${appUrl}/api/admin/settings`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(settingsRes.status, 200);
    const settingsRaw = await settingsRes.text();
    assert.ok(!settingsRaw.includes(config.encryptionKey));
    const settings = JSON.parse(settingsRaw) as {
      pricing: { defaultInputCostPerToken: number; defaultOutputCostPerToken: number };
      system: {
        appVersion: string;
        schemaVersion: number;
        requiredSchemaVersion: number;
        encryptionKeyFingerprintPrefix: string;
        encryptionVerified: boolean;
        migrations: unknown[];
      };
    };
    assert.equal(settings.system.appVersion, APP_VERSION);
    assert.equal(settings.system.requiredSchemaVersion, REQUIRED_SCHEMA_VERSION);
    assert.equal(settings.system.encryptionVerified, true);
    assert.equal(settings.system.encryptionKeyFingerprintPrefix.length, 16);
    assert.ok(settings.system.migrations.length >= 2);

    // Create Key A (global pricing) and Key B (custom pricing override)
    const createKeyARes = await fetch(`${appUrl}/api/admin/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-global-key`,
        dailyRequestLimit: 10,
        dailyTokenLimit: 1000,
        monthlyTokenLimit: 5000,
      }),
    });
    assert.equal(createKeyARes.status, 201);
    const keyA = (await createKeyARes.json()) as { key: { id: string }; secretKey: string };
    createdKeyIds.push(keyA.key.id);

    const customInputRate = 0.0001; // $100 / 1M
    const customOutputRate = 0.0005; // $500 / 1M
    const createKeyBRes = await fetch(`${appUrl}/api/admin/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-custom-key`,
        inputCostPerToken: customInputRate,
        outputCostPerToken: customOutputRate,
      }),
    });
    assert.equal(createKeyBRes.status, 201);
    const keyB = (await createKeyBRes.json()) as { key: { id: string }; secretKey: string };
    createdKeyIds.push(keyB.key.id);

    // Verify stored key_encrypted uses versioned HKDF format
    const encRes = await query<{ key_encrypted: string; encryption_key_id: string }>(
      'SELECT key_encrypted, encryption_key_id FROM api_keys WHERE id = $1',
      [keyA.key.id],
    );
    assert.equal(encRes.rows[0]?.encryption_key_id, config.encryptionKeyId);
    assert.ok(encRes.rows[0]?.key_encrypted.startsWith(`${config.encryptionKeyId}:`));

    // Call /v1/chat with Key A (mock returns input_tokens=13, output_tokens=9)
    const chatARes = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keyA.secretKey },
      body: JSON.stringify({ message: 'Pricing test global' }),
    });
    assert.equal(chatARes.status, 200);
    const chatA = (await chatARes.json()) as {
      conversation_id: string;
      request_id: string;
      usage: { input_tokens: number; output_tokens: number; cost_usd: number };
    };
    createdSessionIds.push(chatA.conversation_id);
    createdRequestIds.push(chatA.request_id);
    const expectedGlobalInputUsd = Number((13 * globalInputRate).toFixed(8));
    const expectedGlobalOutputUsd = Number((9 * globalOutputRate).toFixed(8));
    const expectedGlobalTotalUsd = Number(
      (expectedGlobalInputUsd + expectedGlobalOutputUsd).toFixed(8),
    );
    assert.equal(chatA.usage.cost_usd, expectedGlobalTotalUsd);

    // Call /v1/chat with Key B (mock returns input_tokens=13, output_tokens=9)
    const chatBRes = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keyB.secretKey },
      body: JSON.stringify({ message: 'Pricing test custom' }),
    });
    assert.equal(chatBRes.status, 200);
    const chatB = (await chatBRes.json()) as {
      conversation_id: string;
      request_id: string;
      usage: { input_tokens: number; output_tokens: number; cost_usd: number };
    };
    createdSessionIds.push(chatB.conversation_id);
    createdRequestIds.push(chatB.request_id);
    const expectedCustomInputUsd = Number((13 * customInputRate).toFixed(8));
    const expectedCustomOutputUsd = Number((9 * customOutputRate).toFixed(8));
    const expectedCustomTotalUsd = Number(
      (expectedCustomInputUsd + expectedCustomOutputUsd).toFixed(8),
    );
    assert.equal(chatB.usage.cost_usd, expectedCustomTotalUsd);

    // Verify stored costs in api_requests and conversations
    const reqARow = await query<{
      input_cost_usd: string;
      output_cost_usd: string;
      total_cost_usd: string;
    }>('SELECT input_cost_usd, output_cost_usd, total_cost_usd FROM api_requests WHERE id = $1', [
      chatA.request_id,
    ]);
    assert.equal(Number(reqARow.rows[0]?.input_cost_usd), expectedGlobalInputUsd);
    assert.equal(Number(reqARow.rows[0]?.output_cost_usd), expectedGlobalOutputUsd);
    assert.equal(Number(reqARow.rows[0]?.total_cost_usd), expectedGlobalTotalUsd);

    const convBRow = await query<{ total_cost_usd: string }>(
      'SELECT total_cost_usd FROM conversations WHERE api_key_id = $1 AND external_session_id = $2',
      [keyB.key.id, chatB.conversation_id],
    );
    assert.equal(Number(convBRow.rows[0]?.total_cost_usd), expectedCustomTotalUsd);

    // Auth separation checks
    const [adminOnMe, adminOnUsage, keyOnSettings] = await Promise.all([
      fetch(`${appUrl}/v1/me`, { headers: { cookie: adminCookie } }),
      fetch(`${appUrl}/v1/usage?days=7`, { headers: { cookie: adminCookie } }),
      fetch(`${appUrl}/api/admin/settings`, { headers: { 'x-api-key': keyA.secretKey } }),
    ]);
    assert.equal(adminOnMe.status, 401);
    assert.equal(adminOnUsage.status, 401);
    assert.equal(keyOnSettings.status, 401);

    // Call Key Portal endpoints and confirm zero inflation of api_requests
    const [meARes, usageARes, reqsARes, meBRes, usageBRes] = await Promise.all([
      fetch(`${appUrl}/v1/me`, { headers: { 'x-api-key': keyA.secretKey } }),
      fetch(`${appUrl}/v1/usage?days=7`, { headers: { 'x-api-key': keyA.secretKey } }),
      fetch(`${appUrl}/v1/usage/requests?page=1&pageSize=10`, {
        headers: { 'x-api-key': keyA.secretKey },
      }),
      fetch(`${appUrl}/v1/me`, { headers: { 'x-api-key': keyB.secretKey } }),
      fetch(`${appUrl}/v1/usage?days=7`, { headers: { 'x-api-key': keyB.secretKey } }),
    ]);

    assert.equal(meARes.status, 200);
    const meA = (await meARes.json()) as {
      pricing: { source: string; inputCostPerToken: number };
      currentQuota: {
        requestsToday: number;
        tokensToday: number;
        costTodayUsd: number;
        remainingDailyRequests: number | null;
        remainingDailyTokens: number | null;
        remainingMonthlyTokens: number | null;
      };
    };
    assert.equal(meA.pricing.source, 'global');
    assert.equal(meA.pricing.inputCostPerToken, globalInputRate);
    assert.equal(meA.currentQuota.requestsToday, 1);
    assert.equal(meA.currentQuota.tokensToday, 22);
    assert.equal(meA.currentQuota.costTodayUsd, expectedGlobalTotalUsd);
    assert.equal(meA.currentQuota.remainingDailyRequests, 9);
    assert.equal(meA.currentQuota.remainingDailyTokens, 978);
    assert.equal(meA.currentQuota.remainingMonthlyTokens, 4978);

    assert.equal(usageARes.status, 200);
    const usageA = (await usageARes.json()) as {
      periodDays: number;
      dailySeries: unknown[];
      totals: { totalRequests: number; totalCostUsd: number };
      byModel: Array<{ model: string; costUsd: number }>;
    };
    assert.equal(usageA.periodDays, 7);
    assert.equal(usageA.dailySeries.length, 7);
    assert.equal(usageA.totals.totalRequests, 1);
    assert.equal(usageA.totals.totalCostUsd, expectedGlobalTotalUsd);
    assert.equal(usageA.byModel.length, 1);
    assert.equal(usageA.byModel[0]?.costUsd, expectedGlobalTotalUsd);

    assert.equal(reqsARes.status, 200);
    const reqsA = (await reqsARes.json()) as {
      total: number;
      items: Array<{ id: string; totalCostUsd: number }>;
    };
    assert.equal(reqsA.total, 1);
    assert.equal(reqsA.items[0]?.id, chatA.request_id);
    assert.equal(reqsA.items[0]?.totalCostUsd, expectedGlobalTotalUsd);

    // Tenant isolation: Key B sees only Key B's request and custom pricing
    assert.equal(meBRes.status, 200);
    const meB = (await meBRes.json()) as {
      pricing: { source: string; inputCostPerToken: number };
      currentQuota: { requestsToday: number; costTodayUsd: number; remainingDailyRequests: number | null };
    };
    assert.equal(meB.pricing.source, 'custom');
    assert.equal(meB.pricing.inputCostPerToken, customInputRate);
    assert.equal(meB.currentQuota.requestsToday, 1);
    assert.equal(meB.currentQuota.costTodayUsd, expectedCustomTotalUsd);
    assert.equal(meB.currentQuota.remainingDailyRequests, null);

    assert.equal(usageBRes.status, 200);
    const usageB = (await usageBRes.json()) as {
      totals: { totalRequests: number; totalCostUsd: number };
    };
    assert.equal(usageB.totals.totalRequests, 1);
    assert.equal(usageB.totals.totalCostUsd, expectedCustomTotalUsd);

    // Portal calls did NOT create extra rows in api_requests
    const countCheck = await query<{ count: string }>(
      'SELECT COUNT(*)::int AS count FROM api_requests WHERE api_key_id = ANY($1::uuid[])',
      [[keyA.key.id, keyB.key.id]],
    );
    assert.equal(Number(countCheck.rows[0]?.count), 2);
  });

  it('14. startup preflight validates DB version/schema and upstream gateway auth', async () => {
    const dbOk = await checkDatabaseHealth();
    assert.equal(dbOk.ok, true);
    assert.equal(dbOk.schemaMatch, true);
    assert.equal(dbOk.schemaVersion, REQUIRED_SCHEMA_VERSION);
    assert.equal(dbOk.appVersion, APP_VERSION);

    await assert.rejects(
      () => checkDatabaseHealth({ expectedSchemaVersion: REQUIRED_SCHEMA_VERSION + 1 }),
      /schema version mismatch/i,
    );
    await assert.rejects(
      () => checkDatabaseHealth({ expectedAppVersion: '9.9.9' }),
      /app version mismatch/i,
    );

    const gwOk = await checkUpstreamGatewayHealth({
      upstreamBaseUrl: mockUrl,
      upstreamApiKey: MOCK_UPSTREAM_KEY,
      upstreamAnthropicVersion: '2023-06-01',
    });
    assert.equal(gwOk.ok, true);
    assert.equal(gwOk.status, 200);
    assert.equal(gwOk.modelCount, 2);

    await assert.rejects(
      () =>
        checkUpstreamGatewayHealth({
          upstreamBaseUrl: mockUrl,
          upstreamApiKey: 'wrong-upstream-key',
          upstreamAnthropicVersion: '2023-06-01',
        }),
      /authentication failed/i,
    );

    await assert.rejects(
      () =>
        checkUpstreamGatewayHealth({
          upstreamBaseUrl: 'http://127.0.0.1:1',
          upstreamApiKey: MOCK_UPSTREAM_KEY,
          upstreamAnthropicVersion: '2023-06-01',
          timeoutMs: 2000,
        }),
      /unreachable/i,
    );

    const healthRes = await fetch(`${appUrl}/healthz?fresh=1`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      db: string;
      schemaMatch: boolean;
      appVersion: string;
      schemaVersion: number;
      gateway: { ok: boolean; modelCount: number | null };
    };
    assert.equal(health.ok, true);
    assert.equal(health.db, 'connected');
    assert.equal(health.schemaMatch, true);
    assert.equal(health.appVersion, APP_VERSION);
    assert.equal(health.schemaVersion, REQUIRED_SCHEMA_VERSION);
    assert.equal(health.gateway.ok, true);
    assert.equal(health.gateway.modelCount, 2);
  });
});
