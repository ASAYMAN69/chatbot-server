import { APP_VERSION, REQUIRED_SCHEMA_VERSION } from '@chatbot/shared';
import type { AppConfig } from '../config.js';
import { pool } from '../db/pool.js';
import { computeEncryptionKeyFingerprint, decryptSecret } from './crypto.js';

export async function verifyStaticEncryptionKey(appConfig: AppConfig): Promise<void> {
  const fingerprint = computeEncryptionKeyFingerprint(appConfig.encryptionKey);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    try {
      const metaRes = await client.query<{
        encryption_key_id: string;
        encryption_key_fingerprint: string;
      }>(
        `SELECT encryption_key_id, encryption_key_fingerprint
         FROM system_metadata
         WHERE id = 1
         FOR UPDATE`,
      );

      const meta = metaRes.rows[0];
      if (!meta) {
        await client.query(
          `INSERT INTO system_metadata (
             id, schema_version, app_version, encryption_key_id, encryption_key_fingerprint, updated_at
           ) VALUES (1, $1, $2, $3, $4, now())`,
          [REQUIRED_SCHEMA_VERSION, APP_VERSION, appConfig.encryptionKeyId, fingerprint],
        );
      } else if (!meta.encryption_key_fingerprint) {
        await client.query(
          `UPDATE system_metadata
           SET encryption_key_id = $1,
               encryption_key_fingerprint = $2,
               updated_at = now()
           WHERE id = 1`,
          [appConfig.encryptionKeyId, fingerprint],
        );
      } else if (meta.encryption_key_fingerprint !== fingerprint) {
        throw new Error(
          'ENCRYPTION_KEY mismatch: configured .env ENCRYPTION_KEY does not match the database fingerprint. Refusing to boot to prevent corrupting encrypted API keys.',
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }

    const sampleRes = await client.query<{ id: string; key_encrypted: string }>(
      'SELECT id, key_encrypted FROM api_keys ORDER BY created_at ASC LIMIT 1',
    );
    const sample = sampleRes.rows[0];
    if (sample) {
      try {
        decryptSecret(sample.key_encrypted, appConfig.encryptionKey);
      } catch {
        throw new Error(
          `ENCRYPTION_KEY verification failed: unable to decrypt existing API key record (${sample.id}). Refusing to boot.`,
        );
      }
    }
  } finally {
    client.release();
  }
}
