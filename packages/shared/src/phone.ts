/**
 * Phone normalization (spec 4.3 + developer note 13.1).
 *
 * "Phone normalization is everything." Pakistani numbers arrive as
 * `03XX...`, `923XX...`, `+923XX...`, `00923XX...` (with arbitrary spaces,
 * dashes and parentheses). This single utility converts all of them to the
 * canonical E.164 form `+923XXXXXXXXX` and MUST be used at every ingestion
 * point (Shopify webhooks, WhatsApp, ManyChat, courier consignees, manual
 * order forms) — identity merge fails silently without it.
 *
 * Rules for PK (the only supported default country for now):
 *   - A PK mobile number is `+92` followed by exactly 10 digits, the first
 *     of which is `3` (i.e. `3XXXXXXXXX`).
 *   - Accepted inputs (after stripping formatting):
 *       `03XXXXXXXXX`     local form, 11 digits
 *       `3XXXXXXXXX`      bare subscriber number, 10 digits
 *       `923XXXXXXXXX`    country code without `+`, 12 digits
 *       `+923XXXXXXXXX`   already E.164
 *       `00923XXXXXXXXX`  international dialing prefix, 14 digits
 *       `+9203XXXXXXXXX`  country code with the local trunk `0` kept (a
 *                         common real typing mistake, e.g. "+92-0300-...")
 *   - PK landlines (e.g. `021...` Karachi) are NOT mobile numbers and are
 *     rejected — the identity key is a WhatsApp-capable mobile number.
 *   - Inputs with an explicit non-PK country code (`+`) are passed through
 *     as `+<digits>` when they look like plausible E.164, since foreign
 *     customers do exist; everything else returns `null`.
 */

/** Generic E.164 sanity check: 8–15 digits, no leading zero. */
const GENERIC_E164_DIGITS_REGEX = /^[1-9]\d{7,14}$/;

/**
 * Strips a spurious local trunk `0` kept after the `92` country code (e.g.
 * a customer typing `+92-0300-1234567` instead of `+92-300-1234567` —
 * common enough in practice that rejecting it outright silently breaks
 * identity resolution for real customers). Only strips when doing so
 * yields a plausible 10-digit mobile subscriber number; otherwise returns
 * the input unchanged so the existing length check still rejects it.
 */
function stripLeadingTrunkZero(rest: string): string {
  return rest.length === 11 && rest.startsWith("03") ? rest.slice(1) : rest;
}

/**
 * Normalizes a raw phone string to E.164. Returns `null` for clearly
 * invalid input (empty, letters, landlines, wrong digit counts).
 *
 * @param input           Raw phone as received from any channel.
 * @param defaultCountry  Country assumed for local formats. Only `"PK"` is
 *                        supported today; the parameter exists so future
 *                        markets do not change the call-sites.
 */
export function normalizePhone(
  input: string,
  defaultCountry: "PK" = "PK",
): string | null {
  if (typeof input !== "string" || defaultCountry !== "PK") return null;

  const trimmed = input.trim();
  if (trimmed === "") return null;

  // Reject anything containing letters — "call me maybe" is not a phone
  // number, and silently stripping letters would mask bad data.
  if (/[a-z]/i.test(trimmed)) return null;

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, ""); // strip spaces/dashes/parens/dots
  if (digits === "") return null;

  // Order matters: the `0092` international prefix must be checked before
  // the local `0` prefix.
  if (digits.startsWith("0092")) {
    // 00 92 3XXXXXXXXX → 14 digits total
    const rest = stripLeadingTrunkZero(digits.slice(4));
    return rest.length === 10 && rest.startsWith("3") ? `+92${rest}` : null;
  }

  if (digits.startsWith("92") && !hasPlus) {
    // 92 3XXXXXXXXX → 12 digits total (no `+` typed)
    const rest = stripLeadingTrunkZero(digits.slice(2));
    return rest.length === 10 && rest.startsWith("3") ? `+92${rest}` : null;
  }

  if (hasPlus) {
    if (digits.startsWith("92")) {
      // +92 3XXXXXXXXX
      const rest = stripLeadingTrunkZero(digits.slice(2));
      return rest.length === 10 && rest.startsWith("3") ? `+92${rest}` : null;
    }
    // Explicit foreign country code: pass through when E.164-plausible.
    return GENERIC_E164_DIGITS_REGEX.test(digits) ? `+${digits}` : null;
  }

  if (digits.startsWith("0")) {
    // 0 3XXXXXXXXX → 11 digits total. `02...`/`04...` etc. are landlines
    // or invalid — reject.
    const rest = digits.slice(1);
    return rest.length === 10 && rest.startsWith("3") ? `+92${rest}` : null;
  }

  if (digits.startsWith("3")) {
    // Bare subscriber number: 3XXXXXXXXX → 10 digits.
    return digits.length === 10 ? `+92${digits}` : null;
  }

  return null;
}

/**
 * Pakistani mobile in local display/storage form (`03XXXXXXXXX`) for order
 * shipping phones and UI. Accepts the same inputs as {@link normalizePhone}
 * (including Shopify `+9203…` mistakes). Returns `null` when the number is
 * not a valid PK mobile. Foreign E.164 numbers are returned unchanged.
 */
export function formatPhoneLocalPK(input: string | null | undefined): string | null {
  if (input == null || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (trimmed === "") return null;

  const e164 = normalizePhone(trimmed);
  if (e164) {
    const digits = e164.replace(/\D/g, "");
    if (digits.startsWith("92") && digits.length === 12 && digits.charAt(2) === "3") {
      return `0${digits.slice(2)}`;
    }
    if (e164.startsWith("+") && !digits.startsWith("92")) {
      return e164;
    }
  }

  let digits = trimmed.replace(/\D/g, "");
  if (digits.startsWith("92")) {
    digits = digits.slice(2);
  }
  while (digits.startsWith("0") && digits.length > 11) {
    digits = digits.slice(1);
  }
  if (/^03\d{9}$/.test(digits)) {
    return digits;
  }
  if (/^3\d{9}$/.test(digits)) {
    return `0${digits}`;
  }
  return null;
}

/**
 * Validates a PK mobile and returns the local `03…` form for
 * `orders.shipping_phone`. Customer identity still uses E.164 via
 * {@link normalizePhone} separately.
 */
export function normalizeOrderShippingPhone(input: string): string | null {
  if (!normalizePhone(input)) return null;
  return formatPhoneLocalPK(input);
}

/**
 * Masks a phone number for logging (spec 9.5: "mask phone numbers in logs").
 * Keeps only the last 3 digits: `+923001234567` → `+*********567`.
 * MUST be used anywhere a phone (or a payload field that may contain one)
 * is written to logs.
 */
export function maskPhone(input: string | null | undefined): string {
  if (typeof input !== "string" || input.trim() === "") return "(none)";
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length <= 3) return "***";
  const prefix = trimmed.startsWith("+") ? "+" : "";
  return `${prefix}${"*".repeat(digits.length - 3)}${digits.slice(-3)}`;
}
