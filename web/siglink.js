// Pure signed-link logic shared by the browser UI and the Node cross-check
// script. Link format:
//   <path>?exp=<unix>&scope=<csv>&sig=<base64url(HMAC-SHA256(key, canonical))>
//   canonical = "v1\n" + path + "\n" + exp + "\n" + normalizedScope

export const RESULT = {
  OK: "ok",
  FORMAT_ERROR: "format_error",
  VERIFY_FAILED: "verify_failed",
};

export const CODE = {
  OK: "ok",
  NOT_A_URL: "not_a_url",
  MISSING_PARAM: "missing_param",
  BAD_EXP: "bad_exp",
  BAD_SIG_ENCODING: "bad_sig_encoding",
  BAD_SIG_LENGTH: "bad_sig_length",
  SIGNATURE_MISMATCH: "signature_mismatch",
  EXPIRED: "expired",
  PERMISSION_MISMATCH: "permission_mismatch",
};

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const SIG_BYTES = 32; // HMAC-SHA256 output length

export function normalizeScope(scope) {
  return String(scope || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join(",");
}

export function canonicalString(path, exp, scope) {
  return `v1\n${path}\n${exp}\n${normalizeScope(scope)}`;
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSha256(key, message) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return new Uint8Array(sig);
}

export async function signLink(key, path, exp, scope) {
  const sigBytes = await hmacSha256(key, canonicalString(path, exp, scope));
  return bytesToBase64Url(sigBytes);
}

export function buildLink(path, exp, scope, sig) {
  return `${path}?exp=${exp}&scope=${encodeURIComponent(normalizeScope(scope))}&sig=${sig}`;
}
// Parse a link into its claims. Returns { ok, code, claims } where claims
// holds { path, exp, scope, sig } on success. Never throws.
export function parseLink(input) {
  let url;
  try {
    url = new URL(String(input).trim(), "https://local.invalid");
  } catch {
    return { ok: false, code: CODE.NOT_A_URL };
  }
  const q = url.searchParams;
  const expRaw = q.get("exp");
  const scopeRaw = q.get("scope");
  const sig = q.get("sig");
  if (expRaw === null || scopeRaw === null || sig === null) {
    return { ok: false, code: CODE.MISSING_PARAM };
  }
  if (!/^-?\d+$/.test(expRaw)) {
    return { ok: false, code: CODE.BAD_EXP };
  }
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp)) {
    return { ok: false, code: CODE.BAD_EXP };
  }
  if (!B64URL_RE.test(sig)) {
    return { ok: false, code: CODE.BAD_SIG_ENCODING };
  }
  let sigBytes;
  try {
    sigBytes = base64UrlToBytes(sig);
  } catch {
    return { ok: false, code: CODE.BAD_SIG_ENCODING };
  }
  if (sigBytes.length !== SIG_BYTES) {
    return { ok: false, code: CODE.BAD_SIG_LENGTH };
  }
  return {
    ok: true,
    claims: { path: url.pathname, exp, scope: normalizeScope(scopeRaw), sig },
  };
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Verify a link. Returns { category, code, claims? }:
//   category "format_error"  -> link cannot even be parsed
//   category "verify_failed" -> parsed, but signature/expiry/permission failed
//   category "ok"            -> all checks passed
export async function verifyLink(input, key, requiredScope, nowSec = Math.floor(Date.now() / 1000)) {
  const parsed = parseLink(input);
  if (!parsed.ok) {
    return { category: RESULT.FORMAT_ERROR, code: parsed.code };
  }
  const { path, exp, scope, sig } = parsed.claims;

  const expected = await hmacSha256(key, canonicalString(path, exp, scope));
  if (!timingSafeEqual(expected, base64UrlToBytes(sig))) {
    return { category: RESULT.VERIFY_FAILED, code: CODE.SIGNATURE_MISMATCH, claims: parsed.claims };
  }
  if (exp <= nowSec) {
    return { category: RESULT.VERIFY_FAILED, code: CODE.EXPIRED, claims: parsed.claims };
  }
  const granted = new Set(normalizeScope(scope).split(",").filter(Boolean));
  const required = normalizeScope(requiredScope).split(",").filter(Boolean);
  if (!required.every((r) => granted.has(r))) {
    return { category: RESULT.VERIFY_FAILED, code: CODE.PERMISSION_MISMATCH, claims: parsed.claims };
  }
  return { category: RESULT.OK, code: CODE.OK, claims: parsed.claims };
}

// Expected category for a mock-server vector, re-evaluated at check time so
// time-sensitive boundary vectors stay deterministic.
export function expectedCategoryFor(vector, nowSec = Math.floor(Date.now() / 1000)) {
  switch (vector.kind) {
    case "valid":
      return vector.exp > nowSec ? RESULT.OK : RESULT.VERIFY_FAILED;
    case "expired":
      return RESULT.VERIFY_FAILED;
    case "tampered_sig":
    case "tampered_path":
      return RESULT.VERIFY_FAILED;
    case "permission":
      return RESULT.VERIFY_FAILED;
    case "malformed":
      return RESULT.FORMAT_ERROR;
    default:
      return null;
  }
}
