import crypto from 'node:crypto';

const MAGIC_HEADER = Buffer.from('HPKBAK01', 'ascii'); // 8 bytes
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HASH_LEN = 32;
const HEADER_LEN = MAGIC_HEADER.length + SALT_LEN + IV_LEN + TAG_LEN + HASH_LEN; // 84 bytes

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Backup passphrase must be at least 6 characters long');
  }
  return crypto.scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

/**
 * Encrypts a SQLite snapshot buffer into a tamper-evident AES-256-GCM .hpkbak envelope.
 */
export function encryptBackupBuffer(plaintext: Buffer, passphrase: string): {
  envelope: Buffer;
  plaintextSha256: string;
} {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);
  const plaintextHash = crypto.createHash('sha256').update(plaintext).digest();

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.concat([MAGIC_HEADER, salt, plaintextHash]));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope = Buffer.concat([MAGIC_HEADER, salt, iv, authTag, plaintextHash, ciphertext]);
  return {
    envelope,
    plaintextSha256: plaintextHash.toString('hex'),
  };
}

/**
 * Decrypts and verifies a .hpkbak envelope, throwing on wrong passphrase or tampered bytes.
 */
export function decryptBackupBuffer(envelope: Buffer, passphrase: string): {
  plaintext: Buffer;
  plaintextSha256: string;
} {
  if (!Buffer.isBuffer(envelope) || envelope.length <= HEADER_LEN) {
    throw new Error('Invalid or truncated backup file');
  }
  const magic = envelope.subarray(0, MAGIC_HEADER.length);
  if (!magic.equals(MAGIC_HEADER)) {
    throw new Error('Unrecognized backup format (expected Happy Pharmacy .hpkbak file)');
  }

  let offset = MAGIC_HEADER.length;
  const salt = envelope.subarray(offset, offset + SALT_LEN);
  offset += SALT_LEN;
  const iv = envelope.subarray(offset, offset + IV_LEN);
  offset += IV_LEN;
  const authTag = envelope.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const expectedHash = envelope.subarray(offset, offset + HASH_LEN);
  offset += HASH_LEN;
  const ciphertext = envelope.subarray(offset);

  const key = deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.concat([MAGIC_HEADER, salt, expectedHash]));
  decipher.setAuthTag(authTag);

  let plaintext: Buffer;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Decryption failed: incorrect passphrase or corrupted backup file');
  }

  const actualHash = crypto.createHash('sha256').update(plaintext).digest();
  if (!crypto.timingSafeEqual(actualHash, expectedHash)) {
    throw new Error('Backup integrity check failed: checksum mismatch');
  }

  return {
    plaintext,
    plaintextSha256: actualHash.toString('hex'),
  };
}
