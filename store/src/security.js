import crypto from "node:crypto";
import { UserError } from "./errors.js";

/* ---------- passwords (scrypt) ---------- */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64")}$${hash.toString("base64")}`;
}
export function verifyPassword(password, stored) {
  try {
    const [alg, n, saltB64, hashB64] = String(stored).split("$");
    if (alg !== "scrypt") return false;
    const expected = Buffer.from(hashB64, "base64");
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, "base64"), expected.length, { N: parseInt(n, 10), r: 8, p: 1 });
    return crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
export function checkPasswordStrength(pw) {
  if (typeof pw !== "string" || pw.length < 10) throw new UserError("Use a password of at least 10 characters.");
  if (pw.length > 200) throw new UserError("That password is too long.");
}

/* ---------- signed session cookie ---------- */
const b64u = (buf) => Buffer.from(buf).toString("base64url");
export function signSession(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
export function readSession(secret, token) {
  if (!token || typeof token !== "string") return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  let given; try { given = Buffer.from(sig, "base64url"); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p.exp || Date.now() > p.exp) return null;
    return p;
  } catch { return null; }
}
export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/* ---------- rate limiting (in memory) ---------- */
export function createLimiter() {
  const hits = new Map();
  const timer = setInterval(() => { const cut = Date.now() - 3600_000; for (const [k, v] of hits) { if (!v.length || v[v.length - 1] < cut) hits.delete(k); } }, 600_000);
  timer.unref();
  return {
    /** Returns true if allowed and records the hit. */
    take(key, max, windowMs) {
      const t = Date.now(); const arr = (hits.get(key) || []).filter((x) => x > t - windowMs);
      if (arr.length >= max) { hits.set(key, arr); return false; }
      arr.push(t); hits.set(key, arr); return true;
    },
    /** Counts without recording. */
    count(key, windowMs) { const t = Date.now(); return (hits.get(key) || []).filter((x) => x > t - windowMs).length; },
    record(key) { const arr = hits.get(key) || []; arr.push(Date.now()); hits.set(key, arr); },
    reset(key) { hits.delete(key); },
  };
}

export const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
export const randomId = (bytes = 16) => crypto.randomBytes(bytes).toString("hex");

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/** Phone numbers are compared by digits only, ignoring spaces, +, dashes. */
export function normalizePhone(p) { return String(p || "").replace(/\D/g, ""); }
