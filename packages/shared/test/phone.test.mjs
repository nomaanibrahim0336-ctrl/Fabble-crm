// Unit tests for normalizePhone (spec 4.3 + developer note 13.1).
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import { maskPhone, normalizePhone, formatPhoneLocalPK, normalizeOrderShippingPhone } from "../dist/phone.js";

const E164 = "+923001234567";

test("normalizes the local 0-prefixed form (03XXXXXXXXX)", () => {
  assert.equal(normalizePhone("03001234567"), E164);
  assert.equal(normalizePhone("03451234567"), "+923451234567");
});

test("normalizes the bare country-code form (923XXXXXXXXX)", () => {
  assert.equal(normalizePhone("923001234567"), E164);
});

test("keeps an already-normalized E.164 number (+923XXXXXXXXX)", () => {
  assert.equal(normalizePhone(E164), E164);
});

test("normalizes the international dialing prefix (00923XXXXXXXXX)", () => {
  assert.equal(normalizePhone("00923001234567"), E164);
});

test("normalizes a bare 10-digit subscriber number (3XXXXXXXXX)", () => {
  assert.equal(normalizePhone("3001234567"), E164);
});

test("strips spaces, dashes, parentheses and dots", () => {
  assert.equal(normalizePhone("0300 1234567"), E164);
  assert.equal(normalizePhone("0300-123-4567"), E164);
  assert.equal(normalizePhone("(0300) 1234567"), E164);
  assert.equal(normalizePhone("+92 300 123 4567"), E164);
  assert.equal(normalizePhone("+92-300-1234567"), E164);
  assert.equal(normalizePhone("0092 300 1234567"), E164);
  assert.equal(normalizePhone("92.300.1234567"), E164);
  assert.equal(normalizePhone("  03001234567  "), E164);
});

test("WhatsApp wa_id style input (digits, country code, no plus)", () => {
  assert.equal(normalizePhone("923001234567"), E164);
});

test("rejects PK landline-ish numbers (identity key is mobile-only)", () => {
  assert.equal(normalizePhone("02134567890"), null); // Karachi landline
  assert.equal(normalizePhone("0211234567"), null);
  assert.equal(normalizePhone("042-35678901"), null); // Lahore landline
  assert.equal(normalizePhone("+92 21 34567890"), null); // E.164 landline
  assert.equal(normalizePhone("9221 34567890"), null);
});

test("rejects wrong digit counts", () => {
  assert.equal(normalizePhone("0300123456"), null); // 10 digits with 0 — too short
  assert.equal(normalizePhone("030012345678"), null); // 12 digits — too long
  assert.equal(normalizePhone("92300123456"), null); // 11 digits after 92 prefix? no — 9 left
  assert.equal(normalizePhone("9230012345678"), null); // 11 after 92 — too long
  assert.equal(normalizePhone("+9230012345"), null);
  assert.equal(normalizePhone("0092300123456"), null);
  assert.equal(normalizePhone("300123456"), null); // 9-digit bare
  assert.equal(normalizePhone("30012345678"), null); // 11-digit bare
});

test("rejects clearly invalid input", () => {
  assert.equal(normalizePhone(""), null);
  assert.equal(normalizePhone("   "), null);
  assert.equal(normalizePhone("---"), null);
  assert.equal(normalizePhone("+"), null);
  assert.equal(normalizePhone("abc"), null);
  assert.equal(normalizePhone("0300abc4567"), null); // letters mixed in
  assert.equal(normalizePhone("N/A"), null);
  assert.equal(normalizePhone("123"), null);
});

test("rejects non-string input defensively", () => {
  assert.equal(normalizePhone(null), null);
  assert.equal(normalizePhone(undefined), null);
  assert.equal(normalizePhone(3001234567), null);
});

test("passes through plausible foreign E.164 numbers typed with +", () => {
  assert.equal(normalizePhone("+1 415 555 0132"), "+14155550132");
  assert.equal(normalizePhone("+971 50 123 4567"), "+971501234567");
});

test("rejects implausible + numbers", () => {
  assert.equal(normalizePhone("+0123456789"), null); // leading zero after +
  assert.equal(normalizePhone("+12345"), null); // too short
  assert.equal(normalizePhone("+1234567890123456"), null); // > 15 digits
});

test("strips a spurious local trunk 0 kept after the 92 country code (real typing mistake)", () => {
  // Bug found by this session's foundation audit: a customer typing the
  // country code AND keeping the local "0" (e.g. "+92-0300-...", a very
  // common real Pakistani typing pattern) previously returned null instead
  // of normalizing -- silently breaking identity resolution for a real
  // customer with no other channel id.
  assert.equal(normalizePhone("+92 0300 1234567"), E164);
  assert.equal(normalizePhone("92-0300-1234567"), E164);
  assert.equal(normalizePhone("0092 0300 1234567"), E164);
  assert.equal(normalizePhone("+920300 1234 567"), E164);
});

test("does not over-strip a genuinely too-long 92-prefixed number", () => {
  // "9230012345678" is 92 + 11 real subscriber digits (not a trunk-zero
  // typo, since it doesn't start with 0) -- must still be rejected.
  assert.equal(normalizePhone("9230012345678"), null);
});

test("explicit defaultCountry='PK' behaves the same", () => {
  assert.equal(normalizePhone("03001234567", "PK"), E164);
});

test("maskPhone keeps only the last 3 digits (spec 9.5)", () => {
  assert.equal(maskPhone("+923001234567"), "+*********567");
  assert.equal(maskPhone("03001234567"), "********567");
  assert.equal(maskPhone("0300-123-4567"), "********567");
  assert.equal(maskPhone(""), "(none)");
  assert.equal(maskPhone(null), "(none)");
  assert.equal(maskPhone(undefined), "(none)");
  assert.equal(maskPhone("123"), "***");
});

test("formatPhoneLocalPK converts E.164 and Shopify +9203… to 03…", () => {
  assert.equal(formatPhoneLocalPK("+923001234567"), "03001234567");
  assert.equal(formatPhoneLocalPK("+9203001234567"), "03001234567");
  assert.equal(formatPhoneLocalPK("923001234567"), "03001234567");
  assert.equal(formatPhoneLocalPK("03001234567"), "03001234567");
  assert.equal(formatPhoneLocalPK("003001234567"), "03001234567");
});

test("normalizeOrderShippingPhone rejects invalid PK mobiles", () => {
  assert.equal(normalizeOrderShippingPhone("03001234567"), "03001234567");
  assert.equal(normalizeOrderShippingPhone("0211234567"), null);
});
