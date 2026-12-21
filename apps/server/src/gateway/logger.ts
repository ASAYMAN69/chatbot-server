import { pool, query } from '../db/pool.js';

const PREVIEW_MAX_LEN = 500;
const MAX_LOG_PAYLOAD_BYTES = 512 * 1024;

export function boundPayloadForLog(
  payload: Record<string, unknown>,
  maxBytes = MAX_LOG_PAYLOAD_BYTES,
): string {
  const json = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(json, 'utf8');
  if (byteLength <= maxBytes) {
    return json;
  }
  return JSON.stringify({
    _truncated: true,
    originalBytes: byteLength,
    preview: json.slice(0, 8192),
  });
}

export function truncatePreview(text: string, maxLen = PREVIEW_MAX_LEN): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 1)}…`;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (block && typeof block === 'object') {
        const record = block as Record<string, unknown>;
        if (typeof record.text === 'string') {
          parts.push(record.text);
        } else if (record.type === 'tool_use' && typeof record.name === 'string') {
          parts.push(`[tool_use: ${record.name}]`);
        } else if (record.type === 'tool_result') {
          const inner = extractTextFromContent(record.content);
          parts.push(inner ? `[tool_result: ${inner}]` : '[tool_result]');
        }
      }
    }
    return parts.join(' ').trim();
  }
  return '';
}

export function extractInputPreview(payload: Record<string, unknown>): string {
  const messages = payload.messages;
  if (Array.isArray(messages) && messages.length > 0) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg && typeof msg === 'object') {
        const record = msg as Record<string, unknown>;
        if (record.role === 'user') {
          const text = extractTextFromContent(record.content);
          if (text) {
            return truncatePreview(text);
          }
        }
      }
    }
    const last = messages[messages.length - 1];
    if (last && typeof last === 'object') {
      const text = extractTextFromContent((last as Record<string, unknown>).content);
      if (text) {
        return truncatePreview(text);
      }
    }
  }
  if (typeof payload.message === 'string') {
    return truncatePreview(payload.message);
  }
  return '';
}

export function extractOutputPreview(payload: Record<string, unknown>): string {
  const directText = extractTextFromContent(payload.content);
  if (directText) {
    return truncatePreview(directText);
  }
  if (typeof payload.reply === 'string') {
    return truncatePreview(payload.reply);
  }
  if (payload.error && typeof payload.error === 'object') {
    const errMsg = (payload.error as Record<string, unknown>).message;
    if (typeof errMsg === 'string') {
      return truncatePreview(errMsg);
    }
  }
  return '';
}

export interface UpsertEndUserInput {
  externalUserId?: string;
  displayName?: string;
  email?: string;
  metadata?: Record<string, unknown>;
}

export async function upsertEndUser(
  apiKeyId: string,
  input: UpsertEndUserInput,
): Promise<string | null> {
  const externalId = input.externalUserId?.trim();
  if (!externalId) {
    return null;
  }

  try {
    const res = await query<{ id: string }>(
      `INSERT INTO end_users (api_key_id, external_user_id, display_name, email, metadata, first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, now(), now())
       ON CONFLICT (api_key_id, external_user_id) DO UPDATE SET
         display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), end_users.display_name),
         email = COALESCE(NULLIF(EXCLUDED.email, ''), end_users.email),
         metadata = CASE
           WHEN EXCLUDED.metadata = '{}'::jsonb THEN end_users.metadata
           ELSE end_users.metadata || EXCLUDED.metadata
         END,
         last_seen_at = now()
       RETURNING id`,
      [
        apiKeyId,
        externalId.slice(0, 200),
        input.displayName ? input.displayName.trim().slice(0, 200) : null,
        input.email ? input.email.trim().slice(0, 254) : null,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    return res.rows[0]?.id ?? null;
  } catch (err) {
    console.warn('[gateway:logger] Failed to upsert end user:', err instanceof Error ? err.message : err);
    return null;
  }
}

export interface RecordApiRequestInput {
  apiKeyId: string | null;
  apiKeyNameSnapshot: string;
  endUserId: string | null;
  endpoint: string;
  model: string;
  stream: boolean;
  statusCode: number;
  errorMessage: string | null;
  requestPayload: Record<string, unknown>;
  responsePayload: Record<string, unknown>;
  inputTextPreview: string;
  outputTextPreview: string;
  inputTokens: number;
  outputTokens: number;
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  inputCostUsd?: number;
  outputCostUsd?: number;
  totalCostUsd?: number;
  latencyMs: number;
  clientIp: string;
  origin: string;
}

export async function recordApiRequest(entry: RecordApiRequestInput): Promise<string | null> {
  const client = await pool.connect();
  try {
    const inputTokens = Math.max(0, Math.trunc(entry.inputTokens));
    const outputTokens = Math.max(0, Math.trunc(entry.outputTokens));
    const latencyMs = Math.max(0, Math.trunc(entry.latencyMs));
    const inputCostPerToken =
      entry.inputCostPerToken !== undefined && Number.isFinite(entry.inputCostPerToken)
        ? Math.max(0, entry.inputCostPerToken)
        : 0;
    const outputCostPerToken =
      entry.outputCostPerToken !== undefined && Number.isFinite(entry.outputCostPerToken)
        ? Math.max(0, entry.outputCostPerToken)
        : 0;
    const inputCostUsd =
      entry.inputCostUsd !== undefined && Number.isFinite(entry.inputCostUsd)
        ? Math.max(0, entry.inputCostUsd)
        : 0;
    const outputCostUsd =
      entry.outputCostUsd !== undefined && Number.isFinite(entry.outputCostUsd)
        ? Math.max(0, entry.outputCostUsd)
        : 0;
    const totalCostUsd =
      entry.totalCostUsd !== undefined && Number.isFinite(entry.totalCostUsd)
        ? Math.max(0, entry.totalCostUsd)
        : 0;

    await client.query('BEGIN');
    try {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO api_requests (
           api_key_id, api_key_name_snapshot, end_user_id,
           endpoint, model, stream, status_code, error_message,
           request_payload, response_payload, input_text_preview, output_text_preview,
           input_tokens, output_tokens, latency_ms, client_ip, origin,
           input_cost_per_token, output_cost_per_token,
           input_cost_usd, output_cost_usd, total_cost_usd
         ) VALUES (
           $1, $2, $3,
           $4, $5, $6, $7, $8,
           $9::jsonb, $10::jsonb, $11, $12,
           $13, $14, $15, $16, $17,
           $18, $19, $20, $21, $22
         )
         RETURNING id`,
        [
          entry.apiKeyId,
          entry.apiKeyNameSnapshot,
          entry.endUserId,
          entry.endpoint,
          entry.model,
          entry.stream,
          entry.statusCode,
          entry.errorMessage,
          boundPayloadForLog(entry.requestPayload),
          boundPayloadForLog(entry.responsePayload),
          entry.inputTextPreview,
          entry.outputTextPreview,
          inputTokens,
          outputTokens,
          latencyMs,
          entry.clientIp,
          entry.origin,
          inputCostPerToken,
          outputCostPerToken,
          inputCostUsd,
          outputCostUsd,
          totalCostUsd,
        ],
      );

      if (entry.apiKeyId) {
        await client.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [
          entry.apiKeyId,
        ]);
      }

      await client.query('COMMIT');
      return inserted.rows[0]?.id ?? null;
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw txErr;
    }
  } catch (err) {
    console.warn('[gateway:logger] Failed to record API request:', err instanceof Error ? err.message : err);
    return null;
  } finally {
    client.release();
  }
}
