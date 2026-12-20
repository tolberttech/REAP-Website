import { now, audit } from "./db.js";
import { UserError, notFound } from "./errors.js";

const t = (v, max, label, required = false) => {
  v = typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim() : "";
  if (required && !v) throw new UserError(`${label} is required.`);
  if (v.length > max) throw new UserError(`${label} must be ${max} characters or fewer.`);
  return v;
};

export function createEnquiry(db, input, { source = "website", conversationId = null } = {}) {
  const name = t(input.name, 80, "Name", true), message = t(input.message, 2000, "Message", true);
  const phone = t(input.phone, 25, "Phone"), email = t(input.email, 120, "Email");
  if (!phone && !email) throw new UserError("Please add a phone number or email so REAP can reply.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("That email address doesn't look right.");
  const res = db.prepare("INSERT INTO enquiries (name, phone, email, topic, message, source, conversation_id, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(name, phone, email, t(input.topic, 80, "Topic"), message, source, conversationId, now());
  audit(db, source, "create", "enquiry", Number(res.lastInsertRowid), {});
  return { id: Number(res.lastInsertRowid) };
}
export function listEnquiries(db, { status = "", limit = 100 } = {}) {
  return db.prepare(`SELECT * FROM enquiries ${status ? "WHERE status = ?" : ""} ORDER BY id DESC LIMIT ?`).all(...(status ? [status] : []), Math.min(limit, 300));
}
export function setEnquiryStatus(db, id, status, actor = "admin") {
  if (!["new", "done"].includes(status)) throw new UserError("Status must be new or done.");
  const r = db.prepare("UPDATE enquiries SET status = ? WHERE id = ?").run(status, Number(id));
  if (!r.changes) throw notFound("Message not found.");
  audit(db, actor, status === "done" ? "resolve" : "reopen", "enquiry", id, {});
  return { id: Number(id), status };
}
