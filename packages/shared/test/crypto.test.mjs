// Unit tests for the credential vault envelope (AES-256-GCM).
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import {
  decryptCredentials,
  encryptCredentials,
  getEncryptionKeyFromEnv,
  parseEncryptionKey,
} from "../dist/crypto.js";

const key = randomBytes(32);

test("round-trips a credentials object", () => {
  const creds = { api_key: "lk_123", api_password: "p@ss/word ürdu" };
  const envelope = encryptCredentials(creds, key);
  assert.deepEqual(decryptCredentials(envelope, key), creds);
});

test("produces a unique IV (and ciphertext) per call", () => {
  const creds = { token: "same-input" };
  const a = encryptCredentials(creds, key);
  const b = encryptCredentials(creds, key);
  assert.notDeepEqual(a.subarray(1, 13), b.subarray(1, 13)); // IV differs
  assert.notDeepEqual(a, b);
});

test("envelope layout is version || iv(12) || tag(16) || ciphertext", () => {
  const envelope = encryptCredentials({}, key);
  assert.equal(envelope[0], 0x01);
  // "{}" is 2 bytes of plaintext -> 2 bytes of ciphertext.
  assert.equal(envelope.length, 1 + 12 + 16 + 2);
});

test("rejects tampered ciphertext (GCM auth)", () => {
  const envelope = encryptCredentials({ token: "secret" }, key);
  envelope[envelope.length - 1] ^= 0xff;
  assert.throws(() => decryptCredentials(envelope, key));
});

test("rejects the wrong key", () => {
  const envelope = encryptCredentials({ token: "secret" }, key);
  assert.throws(() => decryptCredentials(envelope, randomBytes(32)));
});

test("rejects unknown envelope versions and truncated input", () => {
  const envelope = encryptCredentials({ token: "secret" }, key);
  const wrongVersion = Buffer.concat([Buffer.from([0x02]), envelope.subarray(1)]);
  assert.throws(() => decryptCredentials(wrongVersion, key), /version/);
  assert.throws(() => decryptCredentials(envelope.subarray(0, 10), key), /truncated/);
});

test("parseEncryptionKey validates 32-byte hex", () => {
  const hex = randomBytes(32).toString("hex");
  assert.deepEqual(parseEncryptionKey(hex), Buffer.from(hex, "hex"));
  assert.throws(() => parseEncryptionKey("abcd")); // too short
  assert.throws(() => parseEncryptionKey("z".repeat(64))); // not hex
});

test("getEncryptionKeyFromEnv reads CREDENTIALS_ENC_KEY", () => {
  const hex = randomBytes(32).toString("hex");
  assert.deepEqual(
    getEncryptionKeyFromEnv({ CREDENTIALS_ENC_KEY: hex }),
    Buffer.from(hex, "hex"),
  );
  assert.throws(() => getEncryptionKeyFromEnv({}), /Missing required/);
});
