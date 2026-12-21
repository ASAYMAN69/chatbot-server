import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const GCM_IV_BYTES = 12;

function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const saltHex = parts[1];
  const hashHex = parts[2];
  if (!saltHex || !hashHex) {
    return false;
  }

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(saltHex, 'hex');
    expected = Buffer.from(hashHex, 'hex');
  } catch {
    return false;
  }

  if (salt.length === 0 || expected.length === 0) {
    return false;
  }

  const derived = await scryptAsync(password, salt, expected.length);
  if (derived.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function parseHexKey(hexKey: string): Buffer {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes (64 hex characters)');
  }
  return key;
}

const API_KEY_HKDF_INFO = Buffer.from('chatbot-gateway:api-key-at-rest', 'utf8');
const FINGERPRINT_DOMAIN_PREFIX = 'chatbot-gateway:enc-key-fingerprint:v1:';

export function computeEncryptionKeyFingerprint(hexKey: string): string {
  return sha256Hex(`${FINGERPRINT_DOMAIN_PREFIX}${hexKey}`);
}

export function deriveApiKeyCipherKey(hexKey: string, keyId: string): Buffer {
  const normalizedKeyId = keyId.trim();
  if (!normalizedKeyId || normalizedKeyId.includes(':')) {
    throw new Error('Invalid encryption key ID');
  }
  const ikm = parseHexKey(hexKey);
  const derived = crypto.hkdfSync(
    'sha256',
    ikm,
    Buffer.from(normalizedKeyId, 'utf8'),
    API_KEY_HKDF_INFO,
    32,
  );
  return Buffer.from(derived);
}

export function encryptSecret(plaintext: string, hexKey: string, keyId = 'v1'): string {
  const normalizedKeyId = keyId.trim();
  if (!normalizedKeyId || normalizedKeyId.includes(':')) {
    throw new Error('Invalid encryption key ID');
  }
  const key = deriveApiKeyCipherKey(hexKey, normalizedKeyId);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${normalizedKeyId}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string, hexKey: string): string {
  const parts = ciphertext.split(':');
  let key: Buffer;
  let ivB64: string | undefined;
  let tagB64: string | undefined;
  let ctB64: string | undefined;

  if (parts.length === 4) {
    const keyId = parts[0];
    ivB64 = parts[1];
    tagB64 = parts[2];
    ctB64 = parts[3];
    if (!keyId || !ivB64 || !tagB64 || ctB64 === undefined) {
      throw new Error('Invalid encrypted secret format');
    }
    key = deriveApiKeyCipherKey(hexKey, keyId);
  } else if (parts.length === 3) {
    ivB64 = parts[0];
    tagB64 = parts[1];
    ctB64 = parts[2];
    if (!ivB64 || !tagB64 || ctB64 === undefined) {
      throw new Error('Invalid encrypted secret format');
    }
    key = parseHexKey(hexKey);
  } else {
    throw new Error('Invalid encrypted secret format');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const encrypted = Buffer.from(ctB64, 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function generatePublicApiKey(): string {
  return `pk_live_${crypto.randomBytes(24).toString('base64url')}`;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
