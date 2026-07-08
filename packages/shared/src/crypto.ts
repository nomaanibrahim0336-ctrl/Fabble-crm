// Bare "crypto" specifier (not "node:crypto") so client-side bundlers that
// stub node built-ins can resolve this module away; these helpers are only
// ever *called* server-side (API routes / worker).
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

/**
 * Credential vault encryption (spec section 9.1).
 *
 * Integration credentials are stored in `integrations.credentials_encrypted`
 * (bytea) as an AES-256-GCM envelope. Both the web API routes and the worker
 * use these helpers — encryption/decryption happens ONLY server-side and the
 * plaintext never reaches the client.
 *
 * Envelope format (version 1):
 *
 *   byte 0        version marker (0x01)
 *   bytes 1..12   IV — 12 random bytes, unique per encryption call
 *   bytes 13..28  GCM auth tag — 16 bytes
 *   bytes 29..    ciphertext (AES-256-GCM over the UTF-8 JSON plaintext)
 *
 * The version byte lets us rotate the format (e.g. key rotation metadata)
 * without a migration: decrypt switches on it.
 */

const ENVELOPE_VERSION = 0x01;
const IV_LENGTH = 12; // NIST-recommended size for GCM
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32; // AES-256

/** Name of the environment variable holding the hex-encoded 32-byte key. */
export const CREDENTIALS_ENC_KEY_ENV = "CREDENTIALS_ENC_KEY";

/**
 * Parses a hex-encoded encryption key and validates that it decodes to
 * exactly 32 bytes (AES-256). Throws a descriptive error otherwise.
 */
export function parseEncryptionKey(hexKey: string): Buffer {
  const trimmed = hexKey.trim();
  if (!/^[0-9a-fA-F]+$/.test(trimmed) || trimmed.length !== KEY_LENGTH * 2) {
    throw new Error(
      `${CREDENTIALS_ENC_KEY_ENV} must be a ${KEY_LENGTH}-byte hex string ` +
        `(${KEY_LENGTH * 2} hex characters). Generate one with: ` +
        `openssl rand -hex ${KEY_LENGTH}`,
    );
  }
  return Buffer.from(trimmed, "hex");
}

/**
 * Loads and validates the credentials encryption key from the environment
 * (`CREDENTIALS_ENC_KEY`, 32-byte hex per spec section 12).
 */
export function getEncryptionKeyFromEnv(
  env: Record<string, string | undefined> = process.env,
): Buffer {
  const raw = env[CREDENTIALS_ENC_KEY_ENV];
  if (!raw) {
    throw new Error(
      `Missing required environment variable: ${CREDENTIALS_ENC_KEY_ENV}`,
    );
  }
  return parseEncryptionKey(raw);
}

/**
 * Encrypts a credentials object (JSON-serialised) with AES-256-GCM using a
 * fresh random IV. Returns the binary envelope described above, ready to be
 * written to the `credentials_encrypted` bytea column.
 */
export function encryptCredentials(data: object, key: Buffer): Buffer {
  if (key.length !== KEY_LENGTH) {
    throw new Error(`Encryption key must be ${KEY_LENGTH} bytes.`);
  }
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const plaintext = Buffer.from(JSON.stringify(data), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([
    Buffer.from([ENVELOPE_VERSION]),
    iv,
    authTag,
    ciphertext,
  ]);
}

/**
 * Decrypts an envelope produced by {@link encryptCredentials} back into the
 * original object. Throws on unknown envelope versions, truncated input, or
 * GCM authentication failure (tampered/garbled ciphertext or wrong key).
 */
export function decryptCredentials(encrypted: Buffer, key: Buffer): object {
  if (key.length !== KEY_LENGTH) {
    throw new Error(`Encryption key must be ${KEY_LENGTH} bytes.`);
  }
  const minLength = 1 + IV_LENGTH + AUTH_TAG_LENGTH;
  if (encrypted.length < minLength) {
    throw new Error("Encrypted credentials envelope is truncated.");
  }
  const version = encrypted[0];
  if (version !== ENVELOPE_VERSION) {
    throw new Error(`Unknown credentials envelope version: ${version}.`);
  }
  const iv = encrypted.subarray(1, 1 + IV_LENGTH);
  const authTag = encrypted.subarray(1 + IV_LENGTH, minLength);
  const ciphertext = encrypted.subarray(minLength);

  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString("utf8")) as object;
}

/**
 * Decodes a PostgREST `bytea` value (a `\x`-prefixed hex string, or bare hex)
 * into a Buffer — the on-the-wire form of `integrations.credentials_encrypted`
 * before it is passed to {@link decryptCredentials}.
 */
export function byteaToBuffer(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}
