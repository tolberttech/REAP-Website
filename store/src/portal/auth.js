import crypto from "node:crypto";
import QRCode from "qrcode";
import { audit } from "../db.js";
import { UserError, notFound } from "../errors.js";
import { hashPassword, verifyPassword, checkPasswordStrength, sha, safeEqual } from "../security.js";
import { ROLES } from "./roles.js";
import { notify, portalSettings } from "./db.js";

const HOUR = 3600_000, now = () => new Date().toISOString();
/** Field phones stay signed in so work can be saved offline; everyone else signs in daily. */
const sessionMs = (role) => (role === "field" ? 14 * 24 * HOUR : 12 * HOUR);
const DUMMY = hashPassword("not-a-real-password");

/* ---------- authenticator codes (RFC 6238) ---------- */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const toB32 = (buf) => { let bits = "", out = ""; for (const b of buf) bits += b.toString(2).padStart(8, "0"); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)]; return out; };
const fromB32 = (s) => { let bits = ""; for (const c of s) bits += B32.indexOf(c).toString(2).padStart(5, "0"); return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); };
export function totp(secret, step = Math.floor(Date.now() / 30_000)) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", fromB32(secret)).update(msg).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
/** Accepts one step of clock drift, and never the same code twice. */
function checkCode(db, u, code) {
  const c = String(code || "").replace(/\s/g, ""), step = Math.floor(Date.now() / 30_000);
  if (/^\d{6}$/.test(c)) for (const s of [step, step - 1, step + 1]) if (s > u.totp_last && safeEqual(totp(u.totp_secret, s), c)) { db.prepare("UPDATE users SET totp_last = ? WHERE id = ?").run(s, u.id); return true; }
  const left = JSON.parse(u.recovery_json), h = sha(c.toLowerCase()), i = left.indexOf(h);
  if (u.totp_enabled && i >= 0) { left.splice(i, 1); db.prepare("UPDATE users SET recovery_json = ? WHERE id = ?").run(JSON.stringify(left), u.id); audit(db, `${u.name} (#${u.id})`, "recovery_code_used", "user", u.id, ""); return true; }
  return false;
}

/* ---------- sessions ---------- */
export const byId = (db, id) => db.prepare("SELECT * FROM users WHERE id = ?").get(Number(id) || 0);
function startSession(db, u) {
  const token = crypto.randomBytes(32).toString("base64url"), t = Date.now();
  db.prepare("INSERT INTO user_sessions (token_hash, user_id, mfa_ok, created_at, seen_at, expires_at) VALUES (?,?,?,?,?,?)").run(sha(token), u.id, u.totp_enabled ? 0 : 1, now(), t, t + sessionMs(u.role));
  return { token, maxAge: sessionMs(u.role) };
}
export function readUser(db, token) {
  if (!token) return null;
  const s = db.prepare("SELECT * FROM user_sessions WHERE token_hash = ?").get(sha(token)); if (!s || s.expires_at < Date.now()) return null;
  const u = byId(db, s.user_id); if (!u?.active) return null;
  if (Date.now() - s.seen_at > 60_000) { db.prepare("UPDATE user_sessions SET seen_at = ? WHERE token_hash = ?").run(Date.now(), s.token_hash); db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").run(now(), u.id); }
  return { user: u, session: s };
}
/** What still has to happen before this person may use the portal. */
export function stage(db, { user, session }) {
  if (user.totp_enabled && !session.mfa_ok) return "code";
  if (user.must_change) return "password";
  if (!user.totp_enabled && portalSettings(db).mfa_roles.includes(user.role)) return "setup";
  return "ready";
}
export const endSessions = (db, userId, exceptHash = "") => db.prepare("DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?").run(userId, exceptHash);
export function purgeSessions(db) { db.prepare("DELETE FROM user_sessions WHERE expires_at < ?").run(Date.now()); }

export function login(db, limiter, ip, { email, password }) {
  const e = String(email || "").trim().toLowerCase().slice(0, 200), k1 = `plogin:${ip}:${e}`, k2 = `plogin:${e}`, k3 = `plogin-ip:${ip}`;
  if (limiter.count(k1, 900_000) >= 6 || limiter.count(k2, 900_000) >= 30 || limiter.count(k3, 900_000) >= 40) throw new UserError("Too many sign-in attempts. Please wait 15 minutes.", 429, "rate_limited");
  const u = db.prepare("SELECT * FROM users WHERE email = ?").get(e), ok = verifyPassword(String(password || "").slice(0, 300), u?.password_hash || DUMMY);
  if (!u || !ok || !u.active || (u.must_change && u.temp_expires && u.temp_expires < now())) { for (const k of [k1, k2, k3]) limiter.record(k); audit(db, "anonymous", "sign_in_failed", "user", u?.id || "", ""); throw new UserError("That email and password don't match, or the temporary password has expired.", 401, "unauthorized"); }
  limiter.reset(k1); db.prepare("UPDATE users SET last_login_at = ?, last_seen_at = ? WHERE id = ?").run(now(), now(), u.id);
  audit(db, `${u.name} (#${u.id})`, "sign_in", "user", u.id, ""); return startSession(db, u);
}
export function confirmCode(db, limiter, ctx, code) {
  const k = `pcode:${ctx.user.id}`; if (limiter.count(k, 900_000) >= 8) throw new UserError("Too many wrong codes. Please wait 15 minutes.", 429, "rate_limited");
  if (!checkCode(db, ctx.user, code)) { limiter.record(k); throw new UserError("That code isn't right. Check the time on your phone and use the newest code.", 401, "bad_code"); }
  limiter.reset(k); db.prepare("UPDATE user_sessions SET mfa_ok = 1 WHERE token_hash = ?").run(ctx.session.token_hash);
}
export function changePassword(db, ctx, { current, next }) {
  const u = ctx.user; if (!verifyPassword(String(current || ""), u.password_hash)) throw new UserError("Your current password isn't right.", 400, "bad_password");
  checkPasswordStrength(next); if (next === current) throw new UserError("Choose a password you haven't used here before."); if (next.toLowerCase().includes(u.email.split("@")[0].toLowerCase()) && u.email.split("@")[0].length > 3) throw new UserError("Don't use your email name in the password.");
  db.prepare("UPDATE users SET password_hash = ?, must_change = 0, temp_expires = NULL, updated_at = ? WHERE id = ?").run(hashPassword(next), now(), u.id);
  endSessions(db, u.id, ctx.session.token_hash); audit(db, `${u.name} (#${u.id})`, "password_changed", "user", u.id, "");
}
export async function beginMfa(db, u) {
  if (u.totp_enabled) throw new UserError("Extra verification is already on.");
  const secret = toB32(crypto.randomBytes(20)); db.prepare("UPDATE users SET totp_secret = ?, totp_last = 0 WHERE id = ?").run(secret, u.id);
  const url = `otpauth://totp/${encodeURIComponent(`REAP Portal:${u.email}`)}?secret=${secret}&issuer=${encodeURIComponent("REAP Portal")}`;
  return { secret: secret.match(/.{4}/g).join(" "), qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}
export function finishMfa(db, limiter, ctx, code) {
  if (!ctx.user.totp_secret || ctx.user.totp_enabled) throw new UserError("Start the setup again.");
  confirmCode(db, limiter, ctx, code); const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString("hex"));
  db.prepare("UPDATE users SET totp_enabled = 1, recovery_json = ? WHERE id = ?").run(JSON.stringify(codes.map(sha)), ctx.user.id);
  endSessions(db, ctx.user.id, ctx.session.token_hash); audit(db, `${ctx.user.name} (#${ctx.user.id})`, "extra_verification_on", "user", ctx.user.id, ""); return { recovery_codes: codes };
}

/* ---------- people ---------- */
const tempPassword = () => { const a = "abcdefghjkmnpqrstuvwxyz23456789"; return Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => a[crypto.randomInt(a.length)]).join("")).join("-"); };
export const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, role_label: ROLES[u.role]?.label, active: !!u.active, mfa: !!u.totp_enabled, must_change: !!u.must_change, email_notices: !!u.email_notices, last_login_at: u.last_login_at, created_at: u.created_at });
export const listUsers = (db) => db.prepare("SELECT * FROM users ORDER BY active DESC, name").all().map(publicUser);
function cleanUser(input, partial) {
  const v = {}, s = (k, label, max, req) => { if (input[k] === undefined && partial) return; const x = String(input[k] ?? "").trim(); if (req && !x) throw new UserError(`${label} is required.`); if (x.length > max) throw new UserError(`${label} is too long.`); v[k] = x; };
  s("name", "Name", 80, true); s("email", "Email", 120, true); s("phone", "Phone", 25);
  if (v.email !== undefined) { v.email = v.email.toLowerCase(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw new UserError("That email address doesn't look right."); }
  if (input.role !== undefined || !partial) { if (!Object.hasOwn(ROLES, input.role)) throw new UserError("Choose a role."); v.role = input.role; } return v;
}
const dup = (e) => (/UNIQUE/.test(e.message) ? new UserError("Someone already uses that email address.", 409, "duplicate") : e);
const tell = (db, actor, text) => notify(db, { roles: ["ed", "admin"], except: actor?.id, text });
export function createUser(db, actor, input, { password = null } = {}) {
  const v = cleanUser(input), pw = password || tempPassword(), t = now(); let id;
  try { id = Number(db.prepare("INSERT INTO users (name, email, phone, role, password_hash, must_change, temp_expires, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?)").run(v.name, v.email, v.phone || "", v.role, hashPassword(pw), password ? null : new Date(Date.now() + 7 * 24 * HOUR).toISOString(), t, t).lastInsertRowid); } catch (e) { throw dup(e); }
  audit(db, actor ? `${actor.name} (#${actor.id})` : "setup", "create", "user", id, { role: v.role }); if (actor) tell(db, actor, `${actor.name} added ${v.name} as ${ROLES[v.role].label}.`);
  return { user: publicUser(byId(db, id)), temporary_password: pw };
}
const lastAdmin = (db, u) => u.role === "admin" && u.active && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n <= 1;
export function updateUser(db, actor, id, input) {
  const u = byId(db, id); if (!u) throw notFound("Person not found."); const v = cleanUser(input, true); if (input.active !== undefined) v.active = input.active ? 1 : 0;
  if ((v.role && v.role !== u.role) || v.active === 0) { if (u.id === actor.id) throw new UserError("You can't change your own role or switch off your own account. Ask another administrator."); if (lastAdmin(db, u)) throw new UserError("REAP needs at least one active administrator."); }
  const k = Object.keys(v).filter((x) => v[x] !== u[x]); if (!k.length) return publicUser(u);
  try { db.prepare(`UPDATE users SET ${k.map((x) => `${x} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...k.map((x) => v[x]), now(), u.id); } catch (e) { throw dup(e); }
  if (k.includes("role") || k.includes("active") || k.includes("email")) endSessions(db, u.id);
  audit(db, `${actor.name} (#${actor.id})`, "update", "user", u.id, { changed: k, ...(k.includes("role") ? { role: [u.role, v.role] } : {}) });
  if (k.includes("role") || k.includes("active")) tell(db, actor, `${actor.name} changed ${u.name}: ${k.includes("role") ? `now ${ROLES[v.role].label}` : v.active ? "account switched on" : "account switched off"}.`);
  return publicUser(byId(db, u.id));
}
export function resetUser(db, actor, id, { mfa = false } = {}) {
  const u = byId(db, id); if (!u) throw notFound("Person not found."); if (u.id === actor.id) throw new UserError("Change your own password under My account."); const pw = tempPassword();
  db.prepare(`UPDATE users SET password_hash = ?, must_change = 1, temp_expires = ?, updated_at = ?${mfa ? ", totp_enabled = 0, totp_secret = NULL, recovery_json = '[]'" : ""} WHERE id = ?`).run(hashPassword(pw), new Date(Date.now() + 7 * 24 * HOUR).toISOString(), now(), u.id);
  endSessions(db, u.id); audit(db, `${actor.name} (#${actor.id})`, mfa ? "password_and_verification_reset" : "password_reset", "user", u.id, ""); tell(db, actor, `${actor.name} reset the password of ${u.name}.`); return { temporary_password: pw };
}
