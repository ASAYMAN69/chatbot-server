import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootEnvPath = path.resolve(__dirname, '../../../.env');
const cwdEnvPath = path.resolve(process.cwd(), '.env');

if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, override: false });
} else if (fs.existsSync(cwdEnvPath)) {
  dotenv.config({ path: cwdEnvPath, override: false });
} else {
  dotenv.config();
}

const EnvSchema = z.object({
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  ADMIN_USERNAME: z.string().trim().min(1),
  ADMIN_PASSWORD: z.string().min(1),
  SESSION_SECRET: z.string().min(16),
  ENCRYPTION_KEY: z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),
  ENCRYPTION_KEY_ID: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .refine((value) => !value.includes(':'), 'ENCRYPTION_KEY_ID must not contain ":"')
    .default('v1'),
  UPSTREAM_BASE_URL: z.string().trim().url(),
  UPSTREAM_API_KEY: z.string().trim().min(1),
  UPSTREAM_ANTHROPIC_VERSION: z.string().trim().min(1).default('2023-06-01'),
  PGHOST: z.string().trim().min(1),
  PGDATABASE: z.string().trim().min(1),
  PGUSER: z.string().trim().min(1),
  PGPASSWORD: z.string().min(1),
  PGSSLMODE: z.string().trim().default('require'),
  PGCHANNELBINDING: z.string().trim().optional(),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  BODY_LIMIT_BYTES: z.coerce.number().int().min(65536).max(20_971_520).default(2 * 1024 * 1024),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

const env = parsed.data;

export interface AppConfig {
  host: string;
  port: number;
  nodeEnv: 'development' | 'production' | 'test';
  adminUsername: string;
  adminPassword: string;
  sessionSecret: string;
  encryptionKey: string;
  encryptionKeyId: string;
  upstreamBaseUrl: string;
  upstreamApiKey: string;
  upstreamAnthropicVersion: string;
  pgHost: string;
  pgDatabase: string;
  pgUser: string;
  pgPassword: string;
  pgSslMode: string;
  pgChannelBinding: string | undefined;
  pgPoolMax: number;
  bodyLimitBytes: number;
}

export const config: AppConfig = {
  host: env.HOST,
  port: env.PORT,
  nodeEnv: env.NODE_ENV,
  adminUsername: env.ADMIN_USERNAME,
  adminPassword: env.ADMIN_PASSWORD,
  sessionSecret: env.SESSION_SECRET,
  encryptionKey: env.ENCRYPTION_KEY,
  encryptionKeyId: env.ENCRYPTION_KEY_ID,
  upstreamBaseUrl: env.UPSTREAM_BASE_URL.replace(/\/+$/, ''),
  upstreamApiKey: env.UPSTREAM_API_KEY,
  upstreamAnthropicVersion: env.UPSTREAM_ANTHROPIC_VERSION,
  pgHost: env.PGHOST,
  pgDatabase: env.PGDATABASE,
  pgUser: env.PGUSER,
  pgPassword: env.PGPASSWORD,
  pgSslMode: env.PGSSLMODE,
  pgChannelBinding: env.PGCHANNELBINDING,
  pgPoolMax: env.PG_POOL_MAX,
  bodyLimitBytes: env.BODY_LIMIT_BYTES,
};
