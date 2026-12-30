import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { UserError, notFound } from "../errors.js";
import { randomId } from "../security.js";

export const MAX_FILE = 8 * 1024 * 1024;
const dir = (cfg) => { const d = path.join(cfg.dataDir, "private"); fs.mkdirSync(d, { recursive: true }); return d; };
const NAME_RE = /^[a-f0-9]{32}\.[a-z]{3,4}$/;

/** Photos are resized and lose their location data; PDF, Word and Excel files are kept as they are. Nothing here is public. */
async function prepare(buf, name) {
  const head = buf.subarray(0, 12), ext = path.extname(name).toLowerCase();
  if ((head[0] === 0xff && head[1] === 0xd8) || head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || (head.subarray(0, 4).toString() === "RIFF" && head.subarray(8, 12).toString() === "WEBP")) {
    try { return { ext: "jpg", mime: "image/jpeg", buf: await sharp(buf, { limitInputPixels: 50_000_000 }).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 78, mozjpeg: true }).toBuffer() }; }
    catch { throw new UserError("That photo could not be read."); }
  }
  if (head.subarray(0, 5).toString() === "%PDF-") return { ext: "pdf", mime: "application/pdf", buf };
  if (head[0] === 0x50 && head[1] === 0x4b && [".docx", ".xlsx"].includes(ext)) return { ext: ext.slice(1), mime: ext === ".docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buf };
  throw new UserError("Please attach a photo, PDF, Word (.docx) or Excel (.xlsx) file.");
}
export async function addAttachment(db, cfg, u, collection, recordId, file) {
  if (!file?.buffer?.length) throw new UserError("No file was received.");
  if (db.prepare("SELECT COUNT(*) AS n FROM attachments WHERE collection = ? AND record_id = ?").get(collection, recordId).n >= 20) throw new UserError("A record can hold up to 20 files.");
  const name = String(file.originalname || "file").replace(/[^\w .()-]+/g, "_").slice(-80), p = await prepare(file.buffer, name), stored = `${randomId(16)}.${p.ext}`;
  fs.writeFileSync(path.join(dir(cfg), stored), p.buf, { mode: 0o600 });
  return Number(db.prepare("INSERT INTO attachments (collection, record_id, name, mime, size, file, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)").run(collection, recordId, name, p.mime, p.buf.length, stored, u.id, new Date().toISOString()).lastInsertRowid);
}
export const listAttachments = (db, collection, id) => db.prepare("SELECT id, name, mime, size, created_by, created_at FROM attachments WHERE collection = ? AND record_id = ? ORDER BY id").all(collection, Number(id));
export function getAttachment(db, id) { const a = db.prepare("SELECT * FROM attachments WHERE id = ?").get(Number(id) || 0); if (!a || !NAME_RE.test(a.file)) throw notFound("File not found."); return a; }
export const filePath = (cfg, a) => path.join(dir(cfg), a.file);
export function removeAttachment(db, cfg, a) { db.prepare("DELETE FROM attachments WHERE id = ?").run(a.id); fs.rmSync(filePath(cfg, a), { force: true }); }
export function deleteAttachments(db, cfg, collection, id) { for (const a of db.prepare("SELECT * FROM attachments WHERE collection = ? AND record_id = ?").all(collection, id)) removeAttachment(db, cfg, a); }
