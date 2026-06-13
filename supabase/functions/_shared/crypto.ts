// Ported from packages/shared/src/crypto.ts for use in Deno Edge Functions.
// Keep in sync with the Node version — same AES-256-GCM envelope format.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ENVELOPE_VERSION = 0x01;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;

export const CREDENTIALS_ENC_KEY_ENV = "CREDENTIALS_ENC_KEY";

export function parseEncryptionKey(hexKey: string): Buffer {
  const trimmed = hexKey.trim();
  if (!/^[0-9a-fA-F]+$/.test(trimmed) || trimmed.length !== KEY_LENGTH * 2) {
    throw new Error(
      `${CREDENTIALS_ENC_KEY_ENV} must be a ${KEY_LENGTH}-byte hex string (${KEY_LENGTH * 2} hex characters).`,
    );
  }
  return Buffer.from(trimmed, "hex");
}

export function getEncryptionKeyFromEnv(): Buffer {
  const raw = Deno.env.get(CREDENTIALS_ENC_KEY_ENV);
  if (!raw) {
    throw new Error(`Missing required environment variable: ${CREDENTIALS_ENC_KEY_ENV}`);
  }
  return parseEncryptionKey(raw);
}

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

  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString("utf8")) as object;
}

/** Decodes a PostgREST `bytea` value (`\x...` hex string) into a Buffer. */
export function bufferFromBytea(value: string): Buffer {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return Buffer.from(hex, "hex");
}
