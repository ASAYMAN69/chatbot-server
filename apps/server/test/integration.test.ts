import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { ADMIN_API_PREFIX, ADMIN_BASE_PATH, APP_VERSION, REQUIRED_SCHEMA_VERSION } from '@chatbot/shared';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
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
import { REALTIME_WS_PATH } from '../src/realtime.js';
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
  const testTag = `itest-${Date.now()}`;

  before(async () => {
    await runMigrations();
    await verifyStaticEncryptionKey(config);
    await ensureAdminUser(config);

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
        await fetch(`${appUrl}${ADMIN_API_PREFIX}/auth/logout`, {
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
    } finally {
      await app?.close();
      await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
      await closePool();
    }
  });

  let primaryKeyId = '';
  let primarySecretKey = '';
  let sampleLogId = '';

  it('1. rejects unauthenticated admin requests with 401', async () => {
    const [keysRes, overviewRes] = await Promise.all([
      fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`),
      fetch(`${appUrl}${ADMIN_API_PREFIX}/overview`),
    ]);
    assert.equal(keysRes.status, 401);
    assert.equal(overviewRes.status, 401);
  });

  it('2. rejects wrong password and logs in with valid .env credentials', async () => {
    const badRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'definitely-wrong-password' }),
    });
    assert.equal(badRes.status, 401);

    const goodRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/auth/login`, {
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
    const createRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-primary`,
        customerName: 'Integration Test Corp',
        defaultModel: 'claude-sonnet-4-5',
        allowedModels: ['claude-sonnet-4-5'],
        systemPrompt: 'Always be concise.',
        enforceSystemPrompt: true,
        inputCostPerToken: 0.00001,
        outputCostPerToken: 0.00002,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { key: { id: string; status: string }; secretKey: string };
    assert.ok(created.secretKey.startsWith('pk_live_'));
    primaryKeyId = created.key.id;
    primarySecretKey = created.secretKey;
    createdKeyIds.push(primaryKeyId);

    const revealRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys/${primaryKeyId}/reveal`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    });
    assert.equal(revealRes.status, 200);
    const revealed = (await revealRes.json()) as { secretKey: string };
    assert.equal(revealed.secretKey, primarySecretKey);

    const pauseRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys/${primaryKeyId}`, {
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

    const resumeRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys/${primaryKeyId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ status: 'live' }),
    });
    assert.equal(resumeRes.status, 200);
  });

  it('4. proxies non-streaming /v1/messages with upstream key and logs CRM data', async () => {
    const beforeCount = upstreamCalls.length;
    const res = await fetch(`${appUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': primarySecretKey,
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
      input_tokens: number;
      output_tokens: number;
      output_text_preview: string;
    }>(
      `SELECT id, input_tokens, output_tokens, output_text_preview
       FROM api_requests
       WHERE api_key_id = $1 AND stream = false
       ORDER BY created_at DESC LIMIT 1`,
      [primaryKeyId],
    );
    const logRow = dbRes.rows[0];
    assert.ok(logRow);
    createdRequestIds.push(logRow.id);
    sampleLogId = logRow.id;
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

  it('6. /v1/chat is stateless and does not reload prior turns', async () => {
    const turn1Res = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': primarySecretKey },
      body: JSON.stringify({
        message: 'First turn question',
      }),
    });
    assert.equal(turn1Res.status, 200);
    const turn1 = (await turn1Res.json()) as {
      conversation_id?: string;
      request_id: string;
      reply: string;
    };
    assert.equal(turn1.conversation_id, undefined);
    createdRequestIds.push(turn1.request_id);

    const callIndexBeforeTurn2 = upstreamCalls.length;
    const turn2Res = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': primarySecretKey },
      body: JSON.stringify({
        message: 'Second turn follow-up',
      }),
    });
    assert.equal(turn2Res.status, 200);
    const turn2 = (await turn2Res.json()) as {
      conversation_id?: string;
      request_id: string;
      reply: string;
    };
    assert.equal(turn2.conversation_id, undefined);
    createdRequestIds.push(turn2.request_id);
    assert.equal(turn2.reply, 'Mock reply (messages=1)');

    const turn2Upstream = upstreamCalls[callIndexBeforeTurn2];
    assert.ok(turn2Upstream);
    const sentMessages = turn2Upstream.body?.messages as Array<{ role: string; content: string }>;
    assert.equal(sentMessages.length, 1);
    assert.deepEqual(sentMessages[0], { role: 'user', content: 'Second turn follow-up' });
  });

  it('7. enforces RPM limit with 429 on 3rd request', async () => {
    const createRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-rpm`,
        rpmLimit: 2,
        inputCostPerToken: 0.00001,
        outputCostPerToken: 0.00002,
      }),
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
    const [overviewRes, logsRes, logDetailRes] =
      await Promise.all([
        fetch(`${appUrl}${ADMIN_API_PREFIX}/overview`, { headers: { cookie: adminCookie } }),
        fetch(`${appUrl}${ADMIN_API_PREFIX}/logs?apiKeyId=${primaryKeyId}`, {
          headers: { cookie: adminCookie },
        }),
        fetch(`${appUrl}${ADMIN_API_PREFIX}/logs/${sampleLogId}`, { headers: { cookie: adminCookie } }),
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
  });

  it('9. deleting key invalidates cache immediately while preserving historical api_requests', async () => {
    const delRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys/${primaryKeyId}`, {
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

    const logRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/logs/${sampleLogId}`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(logRes.status, 200);
    const logData = (await logRes.json()) as {
      log: { apiKeyId: string | null; apiKeyName: string };
    };
    assert.equal(logData.log.apiKeyId, null);
    assert.equal(logData.log.apiKeyName, `${testTag}-primary`);
  });

  it('10. GET /healthz returns liveness only (no version/schema/system exposure)', async () => {
    const res = await fetch(`${appUrl}/healthz`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      db: string;
      gateway: { ok: boolean };
    };
    assert.equal(body.ok, true);
    assert.equal(body.db, 'connected');
    assert.equal(body.gateway.ok, true);
    const keys = Object.keys(body);
    assert.ok(!keys.includes('appVersion'));
    assert.ok(!keys.includes('schemaVersion'));
    assert.ok(!keys.includes('schemaMatch'));
    assert.ok(!keys.includes('dbError'));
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

  it('13. per-key pricing, key portal endpoints, auth separation, and settings routes closed', async () => {
    // Settings endpoints are removed entirely (404) — no global/system exposure
    const settingsGetRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/settings`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(settingsGetRes.status, 404);
    const settingsPatchRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/settings/pricing`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ defaultInputCostPerToken: 0.00001, defaultOutputCostPerToken: 0.00002 }),
    });
    assert.equal(settingsPatchRes.status, 404);

    const keyAInputRate = 0.00001; // $10 / 1M
    const keyAOutputRate = 0.00002; // $20 / 1M
    const createKeyARes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-key-a`,
        dailyRequestLimit: 10,
        dailyTokenLimit: 1000,
        monthlyTokenLimit: 5000,
        inputCostPerToken: keyAInputRate,
        outputCostPerToken: keyAOutputRate,
      }),
    });
    assert.equal(createKeyARes.status, 201);
    const keyA = (await createKeyARes.json()) as { key: { id: string }; secretKey: string };
    createdKeyIds.push(keyA.key.id);

    const keyBInputRate = 0.0001; // $100 / 1M
    const keyBOutputRate = 0.0005; // $500 / 1M
    const createKeyBRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-key-b`,
        inputCostPerToken: keyBInputRate,
        outputCostPerToken: keyBOutputRate,
      }),
    });
    assert.equal(createKeyBRes.status, 201);
    const keyB = (await createKeyBRes.json()) as { key: { id: string }; secretKey: string };
    createdKeyIds.push(keyB.key.id);

    // Creating a key without per-key pricing is rejected
    const missingPricingRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ name: `${testTag}-no-pricing` }),
    });
    assert.equal(missingPricingRes.status, 400);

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
      body: JSON.stringify({ message: 'Pricing test key A' }),
    });
    assert.equal(chatARes.status, 200);
    const chatA = (await chatARes.json()) as {
      request_id: string;
      usage: { input_tokens: number; output_tokens: number; cost_usd: number };
    };
    createdRequestIds.push(chatA.request_id);
    const expectedAInputUsd = Number((13 * keyAInputRate).toFixed(8));
    const expectedAOutputUsd = Number((9 * keyAOutputRate).toFixed(8));
    const expectedATotalUsd = Number((expectedAInputUsd + expectedAOutputUsd).toFixed(8));
    assert.equal(chatA.usage.cost_usd, expectedATotalUsd);

    // Call /v1/chat with Key B
    const chatBRes = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keyB.secretKey },
      body: JSON.stringify({ message: 'Pricing test key B' }),
    });
    assert.equal(chatBRes.status, 200);
    const chatB = (await chatBRes.json()) as {
      request_id: string;
      usage: { input_tokens: number; output_tokens: number; cost_usd: number };
    };
    createdRequestIds.push(chatB.request_id);
    const expectedBInputUsd = Number((13 * keyBInputRate).toFixed(8));
    const expectedBOutputUsd = Number((9 * keyBOutputRate).toFixed(8));
    const expectedBTotalUsd = Number((expectedBInputUsd + expectedBOutputUsd).toFixed(8));
    assert.equal(chatB.usage.cost_usd, expectedBTotalUsd);

    // Verify stored costs in api_requests per key
    const reqARow = await query<{
      input_cost_usd: string;
      output_cost_usd: string;
      total_cost_usd: string;
    }>('SELECT input_cost_usd, output_cost_usd, total_cost_usd FROM api_requests WHERE id = $1', [
      chatA.request_id,
    ]);
    assert.equal(Number(reqARow.rows[0]?.input_cost_usd), expectedAInputUsd);
    assert.equal(Number(reqARow.rows[0]?.output_cost_usd), expectedAOutputUsd);
    assert.equal(Number(reqARow.rows[0]?.total_cost_usd), expectedATotalUsd);

    const reqBRow = await query<{ total_cost_usd: string }>(
      'SELECT total_cost_usd FROM api_requests WHERE id = $1',
      [chatB.request_id],
    );
    assert.equal(Number(reqBRow.rows[0]?.total_cost_usd), expectedBTotalUsd);

    // Auth separation checks
    const [adminOnMe, adminOnUsage, keyOnSettings] = await Promise.all([
      fetch(`${appUrl}/v1/me`, { headers: { cookie: adminCookie } }),
      fetch(`${appUrl}/v1/usage?days=7`, { headers: { cookie: adminCookie } }),
      fetch(`${appUrl}${ADMIN_API_PREFIX}/settings`, { headers: { 'x-api-key': keyA.secretKey } }),
    ]);
    assert.equal(adminOnMe.status, 401);
    assert.equal(adminOnUsage.status, 401);
    assert.equal(keyOnSettings.status, 404);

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
      pricing: { source: string; inputCostPerToken: number; outputCostPerToken: number };
      currentQuota: {
        requestsToday: number;
        tokensToday: number;
        costTodayUsd: number;
        remainingDailyRequests: number | null;
        remainingDailyTokens: number | null;
        remainingMonthlyTokens: number | null;
      };
    };
    assert.equal(meA.pricing.source, 'key');
    assert.equal(meA.pricing.inputCostPerToken, keyAInputRate);
    assert.equal(meA.pricing.outputCostPerToken, keyAOutputRate);
    assert.equal(meA.currentQuota.requestsToday, 1);
    assert.equal(meA.currentQuota.tokensToday, 22);
    assert.equal(meA.currentQuota.costTodayUsd, expectedATotalUsd);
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
    assert.equal(usageA.totals.totalCostUsd, expectedATotalUsd);
    assert.equal(usageA.byModel.length, 1);
    assert.equal(usageA.byModel[0]?.costUsd, expectedATotalUsd);

    assert.equal(reqsARes.status, 200);
    const reqsA = (await reqsARes.json()) as {
      total: number;
      items: Array<{ id: string; totalCostUsd: number }>;
    };
    assert.equal(reqsA.total, 1);
    assert.equal(reqsA.items[0]?.id, chatA.request_id);
    assert.equal(reqsA.items[0]?.totalCostUsd, expectedATotalUsd);

    // Tenant isolation: Key B sees only Key B's request and its own pricing
    assert.equal(meBRes.status, 200);
    const meB = (await meBRes.json()) as {
      pricing: { source: string; inputCostPerToken: number; outputCostPerToken: number };
      currentQuota: { requestsToday: number; costTodayUsd: number; remainingDailyRequests: number | null };
    };
    assert.equal(meB.pricing.source, 'key');
    assert.equal(meB.pricing.inputCostPerToken, keyBInputRate);
    assert.equal(meB.pricing.outputCostPerToken, keyBOutputRate);
    assert.equal(meB.currentQuota.requestsToday, 1);
    assert.equal(meB.currentQuota.costTodayUsd, expectedBTotalUsd);
    assert.equal(meB.currentQuota.remainingDailyRequests, null);

    assert.equal(usageBRes.status, 200);
    const usageB = (await usageBRes.json()) as {
      totals: { totalRequests: number; totalCostUsd: number };
    };
    assert.equal(usageB.totals.totalRequests, 1);
    assert.equal(usageB.totals.totalCostUsd, expectedBTotalUsd);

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
      gateway: { ok: boolean; modelCount: number | null };
    };
    assert.equal(health.ok, true);
    assert.equal(health.db, 'connected');
    assert.equal(health.gateway.ok, true);
    assert.equal(health.gateway.modelCount, 2);
    const healthKeys = Object.keys(health);
    assert.ok(!healthKeys.includes('appVersion'));
    assert.ok(!healthKeys.includes('schemaVersion'));
    assert.ok(!healthKeys.includes('schemaMatch'));
    assert.ok(!healthKeys.includes('dbError'));
  });

  it('15. MPA pages live under the quirky base with server-side auth; generic paths 404', async () => {
    const loginRes = await fetch(`${appUrl}${ADMIN_BASE_PATH}/login`);
    assert.equal(loginRes.status, 200);
    const loginHtml = await loginRes.text();
    assert.ok(loginHtml.includes('data-page="login"'));
    assert.ok(loginHtml.includes('<div id="root">'));

    // Root and old generic page/API paths are not served
    for (const hidden of ['/', '/overview', '/keys', '/logs', '/settings', '/login']) {
      const res = await fetch(`${appUrl}${hidden}`, { redirect: 'manual' });
      assert.equal(res.status, 404, `${hidden} should not be served`);
    }
    const oldApi = await fetch(`${appUrl}/api/admin/auth/me`);
    assert.equal(oldApi.status, 404);

    const unauthenticated = await fetch(`${appUrl}${ADMIN_BASE_PATH}/overview`, {
      redirect: 'manual',
    });
    assert.equal(unauthenticated.status, 302);
    assert.ok(
      (unauthenticated.headers.get('location') ?? '').startsWith(`${ADMIN_BASE_PATH}/login`),
    );

    const newApi = await fetch(`${appUrl}${ADMIN_API_PREFIX}/auth/me`);
    assert.equal(newApi.status, 401);

    for (const page of ['overview', 'keys', 'logs', 'settings']) {
      const res = await fetch(`${appUrl}${ADMIN_BASE_PATH}/${page}`, {
        headers: { cookie: adminCookie },
        redirect: 'manual',
      });
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.ok(
        html.includes(`data-page="${page}"`),
        `page ${page} should be its own HTML document`,
      );
      assert.ok(html.includes('<div id="root">'));
    }
  });

  it('16. realtime WebSocket authenticates and pushes key/request updates', async () => {
    const wsUrl = `${appUrl.replace(/^http/, 'ws')}${REALTIME_WS_PATH}`;
    const ws = new WebSocket(wsUrl, { headers: { cookie: adminCookie } });
    const received: string[] = [];
    const waiters: Array<{ type: string; resolve: () => void }> = [];

    const waitFor = (type: string, timeoutMs = 5000) =>
      new Promise<void>((resolve, reject) => {
        if (received.includes(type)) {
          resolve();
          return;
        }
        const entry: { type: string; resolve: () => void } = { type, resolve: () => {} };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for WebSocket event "${type}"`));
        }, timeoutMs);
        entry.resolve = () => {
          clearTimeout(timer);
          resolve();
        };
        waiters.push(entry);
      });

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as { type?: string };
        if (!parsed.type) return;
        received.push(parsed.type);
        for (const waiter of [...waiters]) {
          if (waiter.type === parsed.type) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve();
          }
        }
      } catch {
        // Ignore malformed frames
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    await waitFor('connected');

    const createRes = await fetch(`${appUrl}${ADMIN_API_PREFIX}/keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        name: `${testTag}-realtime`,
        inputCostPerToken: 0.00001,
        outputCostPerToken: 0.00002,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { key: { id: string }; secretKey: string };
    createdKeyIds.push(created.key.id);
    await waitFor('keys_updated');

    const chatRes = await fetch(`${appUrl}/v1/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': created.secretKey },
      body: JSON.stringify({ message: 'Realtime socket test' }),
    });
    assert.equal(chatRes.status, 200);
    const chat = (await chatRes.json()) as { request_id: string };
    createdRequestIds.push(chat.request_id);
    await waitFor('requests_updated');

    ws.terminate();

    const unauth = new WebSocket(wsUrl);
    const outcome = await new Promise<string>((resolve) => {
      unauth.once('open', () => {
        unauth.close();
        resolve('open');
      });
      unauth.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(`status:${res.statusCode}`);
      });
      unauth.once('error', () => resolve('error'));
    });
    assert.notEqual(outcome, 'open');
    assert.ok(
      outcome === 'error' || outcome.startsWith('status:401'),
      `unexpected auth result: ${outcome}`,
    );
    unauth.terminate();
  });
});
