import crypto from 'crypto';
import { env } from '../config';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const SALT_LENGTH = 32;

let warnedAboutKey = false;

/**
 * AES-256-GCM needs exactly 32 bytes. A 64-character hex string is that key.
 * A 64-character secret that is not hex (often a base64 value from `openssl rand -base64`)
 * used to throw "Invalid key length" inside the SMTP save route. Express 4 dropped that
 * rejection, so the form only showed "Failed to add SMTP server".
 * Hex keys stay byte-for-byte compatible with passwords already saved.
 */
function encryptionKey(): Buffer {
  const raw = env.ENCRYPTION_KEY.trim();
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (!warnedAboutKey) {
    warnedAboutKey = true;
    console.warn(
      '[crypto] ENCRYPTION_KEY is not 64 hexadecimal characters. Deriving a 32-byte AES key with SHA-256 so SMTP passwords can be saved. Keep this exact value; replacing it makes saved passwords unreadable.'
    );
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

export function assertEncryptionRoundTrip(): void {
  const probe = 'sparkmailer-encryption-probe';
  if (decrypt(encrypt(probe)) !== probe) {
    throw new Error('Encryption round-trip failed');
  }
}

export function encrypt(text: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = encryptionKey();
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

export function decrypt(encryptedText: string): string {
  const [ivHex, authTagHex, encrypted] = encryptedText.split(':');
  if (!ivHex || !authTagHex || !encrypted) {
    throw new Error('Invalid encrypted format');
  }
  
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const key = encryptionKey();
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  
  return decipher.update(encrypted, 'hex', 'utf8') + decipher.final('utf8');
}

export function hashMachineFingerprint(fingerprint: string): string {
  return crypto.createHash('sha256').update(fingerprint).digest('hex');
}

export function generateLicenseKey(): string {
  const segments = Array.from({ length: 4 }, () =>
    crypto.randomBytes(4).toString('hex').toUpperCase()
  );
  return segments.join('-');
}
