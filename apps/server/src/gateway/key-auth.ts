import type { ApiKeyStatus } from '@chatbot/shared';
import type { FastifyRequest } from 'fastify';
import { sha256Hex } from '../auth/crypto.js';
import { query } from '../db/pool.js';

export interface AuthenticatedApiKey {
  id: string;
  name: string;
  customerName: string;
  keyHash: string;
  status: ApiKeyStatus;
  rpmLimit: number | null;
  dailyRequestLimit: number | null;
  dailyTokenLimit: number | null;
  monthlyTokenLimit: number | null;
  maxTokensPerRequest: number | null;
  allowedModels: string[];
  allowedOrigins: string[];
  defaultModel: string | null;
  systemPrompt: string | null;
  enforceSystemPrompt: boolean;
}

export interface AnthropicErrorBody {
  type: 'error';
  error: {
    type: string;
    message: string;
  };
}

export function anthropicError(type: string, message: string): AnthropicErrorBody {
  return {
    type: 'error',
    error: {
      type,
      message,
    },
  };
}

interface CachedKeyEntry {
  key: AuthenticatedApiKey | null;
  expiresAt: number;
}

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 2000;
const keyCache = new Map<string, CachedKeyEntry>();

function cacheSet(keyHash: string, key: AuthenticatedApiKey | null): void {
  if (keyCache.size >= MAX_CACHE_ENTRIES && !keyCache.has(keyHash)) {
    const oldest = keyCache.keys().next().value;
    if (oldest !== undefined) {
      keyCache.delete(oldest);
    }
  }
  keyCache.set(keyHash, { key, expiresAt: Date.now() + CACHE_TTL_MS });
}

export function invalidateKeyCache(keyHash?: string): void {
  if (keyHash) {
    keyCache.delete(keyHash);
  } else {
    keyCache.clear();
  }
}

export function extractRawApiKey(req: FastifyRequest): string | null {
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.trim().length > 0) {
    return xApiKey.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) {
      return token;
    }
  }
  return null;
}

interface ApiKeyDbRow {
  id: string;
  name: string;
  customer_name: string;
  key_hash: string;
  status: ApiKeyStatus;
  rpm_limit: number | null;
  daily_request_limit: number | null;
  daily_token_limit: string | number | null;
  monthly_token_limit: string | number | null;
  max_tokens_per_request: number | null;
  allowed_models: string[] | null;
  allowed_origins: string[] | null;
  default_model: string | null;
  system_prompt: string | null;
  enforce_system_prompt: boolean;
}

export type ResolveKeyResult =
  | { ok: true; key: AuthenticatedApiKey }
  | { ok: false; statusCode: 401 | 403; errorType: string; message: string };

export async function resolveApiKey(rawKey: string | null): Promise<ResolveKeyResult> {
  if (!rawKey) {
    return {
      ok: false,
      statusCode: 401,
      errorType: 'authentication_error',
      message: 'Missing API key. Provide x-api-key or Authorization: Bearer <key>.',
    };
  }

  const keyHash = sha256Hex(rawKey);
  const now = Date.now();
  let key: AuthenticatedApiKey | null | undefined;

  const cached = keyCache.get(keyHash);
  if (cached && cached.expiresAt > now) {
    key = cached.key;
  } else {
    if (cached) {
      keyCache.delete(keyHash);
    }
    const res = await query<ApiKeyDbRow>(
      `SELECT id, name, customer_name, key_hash, status, rpm_limit,
              daily_request_limit, daily_token_limit, monthly_token_limit,
              max_tokens_per_request, allowed_models, allowed_origins,
              default_model, system_prompt, enforce_system_prompt
       FROM api_keys
       WHERE key_hash = $1
       LIMIT 1`,
      [keyHash],
    );
    const row = res.rows[0];
    if (!row) {
      key = null;
    } else {
      key = {
        id: row.id,
        name: row.name,
        customerName: row.customer_name,
        keyHash: row.key_hash,
        status: row.status,
        rpmLimit: row.rpm_limit,
        dailyRequestLimit: row.daily_request_limit,
        dailyTokenLimit: row.daily_token_limit !== null ? Number(row.daily_token_limit) : null,
        monthlyTokenLimit: row.monthly_token_limit !== null ? Number(row.monthly_token_limit) : null,
        maxTokensPerRequest: row.max_tokens_per_request,
        allowedModels: row.allowed_models ?? [],
        allowedOrigins: row.allowed_origins ?? [],
        defaultModel: row.default_model,
        systemPrompt: row.system_prompt,
        enforceSystemPrompt: row.enforce_system_prompt,
      };
    }
    cacheSet(keyHash, key);
  }

  if (!key || key.status === 'revoked') {
    return {
      ok: false,
      statusCode: 401,
      errorType: 'authentication_error',
      message: 'Invalid or revoked API key.',
    };
  }

  if (key.status === 'paused') {
    return {
      ok: false,
      statusCode: 403,
      errorType: 'permission_error',
      message: 'This API key is currently paused.',
    };
  }

  return { ok: true, key };
}

export function checkOriginAllowed(key: AuthenticatedApiKey, origin: string | undefined): boolean {
  if (key.allowedOrigins.length === 0) {
    return true;
  }
  if (!origin) {
    return false;
  }

  const normalizedOrigin = origin.trim().toLowerCase().replace(/\/+$/, '');
  let originHostname = '';
  try {
    originHostname = new URL(normalizedOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }

  for (const allowed of key.allowedOrigins) {
    const pattern = allowed.trim().toLowerCase().replace(/\/+$/, '');
    if (pattern === '*') {
      return true;
    }
    if (pattern === normalizedOrigin || pattern === originHostname) {
      return true;
    }
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // includes leading dot
      if (originHostname.endsWith(suffix) && originHostname.length > suffix.length) {
        return true;
      }
    }
  }

  return false;
}

export function checkModelAllowed(key: AuthenticatedApiKey, model: string | undefined): boolean {
  if (key.allowedModels.length === 0) {
    return true;
  }
  if (!model) {
    return false;
  }
  const normalized = model.trim();
  return key.allowedModels.some((allowed) => allowed.trim() === normalized);
}
