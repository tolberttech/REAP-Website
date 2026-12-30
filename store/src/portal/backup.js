import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { UserError, notFound } from "../errors.js";

/* A backup is one compressed file holding the database and every photo and attachment.
   With BACKUP_KEY set it is encrypted (AES-256-GCM). Format: "REAPB1" + flag, then for encrypted files: salt(16) iv(12) tag(16) + data. */
const MAGIC = Buffer.from("REAPB1"), KEEP = 30;
const keyFrom = (secret, salt) => crypto.scryptSync(secret, salt, 32);
const FILE_RE = /^reap-backup-[\dT-]+\.reapbackup$/;
export const backupDir = (cfg) => { const d = cfg.backupDir || path.join(cfg.dataDir, "backups"); fs.mkdirSync(d, { recursive: true }); return d; };

function pack(entries) { const out = []; for (const [name, buf] of entries) { const n = Buffer.from(name), h = Buffer.alloc(10); h.writeUInt16BE(n.length, 0); h.writeBigUInt64BE(BigInt(buf.length), 2); out.push(h, n, buf); } return Buffer.concat(out); }
function unpack(buf) { const out = []; let i = 0; while (i < buf.length) { const nl = buf.readUInt16BE(i), len = Number(buf.readBigUInt64BE(i + 2)); i += 10; const name = buf.subarray(i, i + nl).toString(); i += nl; if (i + len > buf.length) throw new UserError("This backup file is damaged."); out.push([name, buf.subarray(i, i + len)]); i += len; } return out; }

export function readBackup(file, secret) {
  const b = fs.readFileSync(file); if (!b.subarray(0, 6).equals(MAGIC)) throw new UserError("That is not a REAP backup file."); let body = b.subarray(7);
  if (b[6] === 1) {
    if (!secret) throw new UserError("This backup is encrypted. Set BACKUP_KEY to the key it was made with.");
    const d = crypto.createDecipheriv("aes-256-gcm", keyFrom(secret, body.subarray(0, 16)), body.subarray(16, 28)); d.setAuthTag(body.subarray(28, 44));
    try { body = Buffer.concat([d.update(body.subarray(44)), d.final()]); } catch { throw new UserError("The backup key is wrong, or the file is damaged."); }
  }
  return unpack(zlib.gunzipSync(body));
}
/** Opens the copy, checks the database is sound and that every listed file is inside. */
export function verifyBackup(file, secret) {
  const entries = readBackup(file, secret), dbBuf = entries.find((e) => e[0] === "store.db")?.[1]; if (!dbBuf) throw new UserError("The backup has no database in it.");
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.check`; fs.writeFileSync(tmp, dbBuf, { mode: 0o600 });
  try {
    const t = new DatabaseSync(tmp, { readOnly: true }); const ok = t.prepare("PRAGMA integrity_check").get().integrity_check === "ok", names = new Set(entries.map((e) => e[0]));
    const missing = t.prepare("SELECT file FROM attachments").all().filter((a) => !names.has(`private/${a.file}`)).length, counts = { users: t.prepare("SELECT COUNT(*) AS n FROM users").get().n, orders: t.prepare("SELECT COUNT(*) AS n FROM orders").get().n }; t.close();
    if (!ok) throw new UserError("The database inside this backup is damaged."); return { ok: missing === 0, missing, files: entries.length - 1, ...counts };
  } finally { for (const x of ["", "-shm", "-wal", "-journal"]) fs.rmSync(tmp + x, { force: true }); }
}
export function makeBackup(db, cfg, note = "scheduled") {
  const d = backupDir(cfg), stamp = new Date().toISOString().slice(0, 23).replace(/[:.]/g, "-"), tmp = path.join(d, `tmp-${crypto.randomBytes(6).toString("hex")}.db`), entries = [];
  try { db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); entries.push(["store.db", fs.readFileSync(tmp)]); } finally { fs.rmSync(tmp, { force: true }); }
  for (const sub of ["uploads", "private"]) { const p = path.join(cfg.dataDir, sub); if (fs.existsSync(p)) for (const f of fs.readdirSync(p)) if (/^[a-f0-9]{32}\.[a-z]{3,4}$/.test(f)) entries.push([`${sub}/${f}`, fs.readFileSync(path.join(p, f))]); }
  let body = zlib.gzipSync(pack(entries)); const enc = !!cfg.backupKey;
  if (enc) { const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", keyFrom(cfg.backupKey, salt), iv), data = Buffer.concat([c.update(body), c.final()]); body = Buffer.concat([salt, iv, c.getAuthTag(), data]); }
  const name = `reap-backup-${stamp}.reapbackup`, file = path.join(d, name); fs.writeFileSync(file, Buffer.concat([MAGIC, Buffer.from([enc ? 1 : 0]), body]), { mode: 0o600 });
  const v = verifyBackup(file, cfg.backupKey), id = Number(db.prepare("INSERT INTO backups (at, file, size, encrypted, verified, note) VALUES (?,?,?,?,?,?)").run(new Date().toISOString(), name, fs.statSync(file).size, enc ? 1 : 0, v.ok ? 1 : 0, note).lastInsertRowid);
  for (const old of db.prepare("SELECT * FROM backups ORDER BY id DESC LIMIT -1 OFFSET ?").all(KEEP)) { if (FILE_RE.test(old.file)) fs.rmSync(path.join(d, old.file), { force: true }); db.prepare("DELETE FROM backups WHERE id = ?").run(old.id); }
  return db.prepare("SELECT * FROM backups WHERE id = ?").get(id);
}
export const listBackups = (db) => db.prepare("SELECT * FROM backups ORDER BY id DESC").all();
export function backupFile(db, cfg, id) { const b = db.prepare("SELECT * FROM backups WHERE id = ?").get(Number(id) || 0); if (!b || !FILE_RE.test(b.file)) throw notFound("Backup not found."); const f = path.join(backupDir(cfg), b.file); if (!fs.existsSync(f)) throw notFound("That backup file is no longer on the server."); return { ...b, path: f }; }
/** Makes the daily backup if the last one is older than about a day. */
export function backupIfDue(db, cfg) { const last = db.prepare("SELECT at FROM backups ORDER BY id DESC LIMIT 1").get(); if (!last || Date.now() - Date.parse(last.at) > 23 * 3600_000) return makeBackup(db, cfg); return null; }
/** Writes a backup into an empty folder. Never overwrites a folder that already holds a database. */
export function restoreBackup(file, secret, targetDir) {
  if (fs.existsSync(path.join(targetDir, "store.db"))) throw new UserError(`${targetDir} already has a database. Restore into an empty folder.`);
  const entries = readBackup(file, secret); for (const s of ["uploads", "private"]) fs.mkdirSync(path.join(targetDir, s), { recursive: true });
  for (const [name, buf] of entries) { if (!/^(store\.db|(uploads|private)\/[a-f0-9]{32}\.[a-z]{3,4})$/.test(name)) throw new UserError("Unexpected file name in the backup."); fs.writeFileSync(path.join(targetDir, name), buf, { mode: 0o600 }); }
  return entries.length;
}
