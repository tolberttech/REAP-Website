import express from "express";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { audit, tx } from "../db.js";
import { UserError, notFound } from "../errors.js";
import { parseCookies, checkPasswordStrength } from "../security.js";
import * as orders from "../orders.js";
import * as products from "../products.js";
import * as enquiries from "../enquiries.js";
import { getSettings, saveSettings } from "../settings.js";
import { saveImage, MAX_UPLOAD_BYTES } from "../images.js";
import * as auth from "./auth.js";
import * as rec from "./records.js";
import * as files from "./files.js";
import * as backup from "./backup.js";
import { COLLECTIONS } from "./collections.js";
import { ROLES, MATRIX, DASHBOARDS, SALES } from "./roles.js";
import { notify, portalSettings, PORTAL_DEFAULTS } from "./db.js";
import { dashboard, report, reportList, reportSheets } from "./reports.js";
import { toCsv, toXlsx, parseCsv } from "./sheet.js";
import { orderPayments, orderBalance, receiveForOrder } from "./money.js";
import { expiring } from "./stock.js";
import { mailOn, mailStatus, queueMail, sendWaiting } from "../mail.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const today = () => new Date().toISOString().slice(0, 10);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** First start: creates the platform administrator, who then adds everyone else. */
export function firstAdmin(db, cfg) {
  if (db.prepare("SELECT 1 FROM users LIMIT 1").get() || !cfg.adminPassword) return;
  checkPasswordStrength(cfg.adminPassword);
  auth.createUser(db, null, { name: "Platform administrator", email: cfg.portalAdminEmail, role: "admin" }, { password: cfg.adminPassword });
  console.log(`[portal] First administrator created: ${cfg.portalAdminEmail} (password: your ADMIN_PASSWORD, to be changed at first sign-in)`);
}

/** Reminders: each is sent once per due date. */
export function sendReminders(db) {
  const t = today(), soon = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10), all = (s, ...a) => db.prepare(s).all(...a);
  for (const r of all("SELECT * FROM p_tasks WHERE archived_at IS NULL AND status IN ('todo','doing') AND due <= ? AND assignee IS NOT NULL", t)) notify(db, { users: [r.assignee], text: `${r.due < t ? "Overdue" : "Due today"}: ${r.title}`, link: `tasks/${r.id}`, dedupe: `task:${r.id}:${r.due < t ? "late" : "due"}:${r.due}` });
  for (const e of all("SELECT e.id, e.kind, e.next_due, e.group_id, g.name FROM p_livestock_events e JOIN p_animal_groups g ON g.id = e.group_id WHERE e.archived_at IS NULL AND e.next_due BETWEEN ? AND ?", new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10), soon)) notify(db, { roles: ["farm_manager"], text: `${e.kind.replace("_", " ")} due ${e.next_due}: ${e.name}`, link: `animal_groups/${e.group_id}`, dedupe: `care:${e.id}` });
  for (const a of all("SELECT id, name, next_service AS d FROM p_assets WHERE archived_at IS NULL AND condition != 'disposed' AND next_service <= ?", soon)) notify(db, { roles: ["store", "farm_manager"], text: `Service due ${a.d}: ${a.name}`, link: `assets/${a.id}`, dedupe: `service:${a.id}:${a.d}` });
  for (const x of expiring(db)) notify(db, { roles: ["store"], text: `${x.item}${x.batch ? ` (batch ${x.batch})` : ""} ${x.expired ? "expired" : "expires"} ${x.expiry}: ${x.qty} ${x.unit} left`, link: `items/${x.item_id}`, dedupe: `expiry:${x.item_id}:${x.batch}:${x.expiry}:${x.expired}` });
  for (const b of all("SELECT id, party, due FROM p_bills WHERE archived_at IS NULL AND status = 'open' AND due <= ?", soon)) notify(db, { roles: ["finance"], text: `Bill due ${b.due}: ${b.party}`, link: `bills/${b.id}`, dedupe: `bill:${b.id}:${b.due}` });
  const years = portalSettings(db).retention_years, cut = new Date(Date.now() - years * 365.25 * 86400_000).toISOString().slice(0, 10);
  for (const p of all("SELECT p.id, p.name, p.officer, COUNT(*) AS n FROM p_projects p JOIN p_beneficiaries b ON b.project_id = p.id AND b.status != 'anonymised' WHERE p.end_date IS NOT NULL AND p.end_date < ? GROUP BY p.id", cut)) notify(db, { users: [p.officer], text: `${p.name} ended over ${years} years ago. Review ${p.n} participant records and remove personal details that are no longer needed.`, link: `projects/${p.id}`, dedupe: `retention:${p.id}:${t.slice(0, 7)}` });
  db.prepare("DELETE FROM notifications WHERE at < ? AND read_at IS NOT NULL").run(new Date(Date.now() - 90 * 86400_000).toISOString());
}

export function portalRoutes({ db, cfg, limiter, ipKey, asyncJson }) {
  const api = express.Router(), upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: files.MAX_FILE, files: 1 } });
  const cookie = (v, ms) => `reap_portal=${v}; Path=/portal; HttpOnly; SameSite=Strict${cfg.secureCookies ? "; Secure" : ""}; Max-Age=${Math.floor(ms / 1000)}`;
  const send = (res, name, type, body) => res.set({ "Content-Type": type, "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]+/g, "-")}"`, "X-Content-Type-Options": "nosniff" }).end(body);
  const h = (fn) => async (req, res, next) => { try { await fn(req, res); } catch (e) { next(e); } };

  api.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD"].includes(req.method) && req.get("x-reap-portal") !== "1") return next(new UserError("Missing request header.", 403, "forbidden"));
    req.who = auth.readUser(db, parseCookies(req.headers.cookie).reap_portal); next();
  });

  /* ---------- signing in ---------- */
  const session = (ctx) => { const s = auth.stage(db, ctx), u = auth.publicUser(ctx.user); return s === "ready" ? { stage: s, user: u, ...rec.describe(ctx.user), roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])), dashboards: DASHBOARDS[ctx.user.role] || [], sales: SALES[ctx.user.role] || [], reports: reportList(ctx.user), approvals: rec.approvals(db, ctx.user).filter((a) => !a.own).length, email_on: mailOn(db), unread: db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").get(ctx.user.id).n, demo: cfg.demo } : { stage: s, user: { id: u.id, name: u.name } }; };
  api.post("/login", asyncJson((req, res) => { const s = auth.login(db, limiter, ipKey(req), req.body || {}); res.setHeader("Set-Cookie", cookie(s.token, s.maxAge)); return session(auth.readUser(db, s.token)); }));
  api.post("/logout", (req, res) => { if (req.who) { db.prepare("DELETE FROM user_sessions WHERE token_hash = ?").run(req.who.session.token_hash); audit(db, rec.actorName(req.who.user), "sign_out", "user", req.who.user.id, ""); } res.setHeader("Set-Cookie", cookie("", 0)); res.json({ ok: true }); });
  api.use((req, res, next) => next(req.who ? undefined : new UserError("Please sign in.", 401, "unauthorized")));
  const again = (req) => session(auth.readUser(db, parseCookies(req.headers.cookie).reap_portal));
  api.get("/session", asyncJson((req) => session(req.who)));
  api.post("/login/code", asyncJson((req) => { if (!req.who.user.totp_enabled) throw new UserError("Extra verification is not set up."); auth.confirmCode(db, limiter, req.who, req.body?.code); return again(req); }));
  api.use((req, res, next) => next(auth.stage(db, req.who) === "code" ? new UserError("Enter your verification code.", 401, "code_needed") : undefined));
  api.post("/account/password", asyncJson((req) => { if (!limiter.take(`ppw:${req.who.user.id}`, 10, 900_000)) throw new UserError("Too many attempts. Please wait 15 minutes.", 429, "rate_limited"); auth.changePassword(db, req.who, req.body || {}); return again(req); }));
  const pastPassword = (req, res, next) => next(auth.stage(db, req.who) === "password" ? new UserError("Choose a new password first.", 403, "password_needed") : undefined);
  api.post("/account/mfa/start", pastPassword, asyncJson((req) => auth.beginMfa(db, req.who.user)));
  api.post("/account/mfa/finish", pastPassword, asyncJson((req) => auth.finishMfa(db, limiter, req.who, req.body?.code)));
  api.use((req, res, next) => next(auth.stage(db, req.who) !== "ready" ? new UserError("Finish setting up your account first.", 403, "setup_needed") : undefined));
  api.use((req, res, next) => { req.user = req.who.user; next(); });

  api.put("/account/email", asyncJson((req) => { db.prepare("UPDATE users SET email_notices = ? WHERE id = ?").run(req.body?.on === true ? 1 : 0, req.user.id); return again(req); }));

  /* ---------- notifications, approvals, search ---------- */
  api.get("/notifications", asyncJson((req) => ({ notifications: db.prepare("SELECT id, at, text, link, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 60").all(req.user.id) })));
  api.post("/notifications/read", asyncJson((req) => { db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").run(new Date().toISOString(), req.user.id); return { ok: true }; }));
  api.get("/approvals", asyncJson((req) => ({ approvals: rec.approvals(db, req.user) })));
  api.get("/search", asyncJson((req) => { const q = String(req.query.q || "").trim(); if (q.length < 2) return { results: [] }; const results = []; for (const c of Object.values(COLLECTIONS)) if (rec.canRead(req.user, c) && !c.hidden) for (const r of rec.list(db, req.user, c.id, { q, limit: 5 }).rows) results.push({ collection: c.id, type: c.one, id: r.id, title: r._title, code: r.code }); if (sale(req.user, "read")) for (const o of orders.listOrders(db, { q, limit: 5 })) results.push({ collection: "orders", type: "Order", id: o.ref, title: o.customer_name, code: o.ref }); return { results: results.slice(0, 60) }; }));

  /* ---------- dashboards and reports ---------- */
  api.get("/dashboard/:id", asyncJson((req) => dashboard(db, req.user, req.params.id, req.query)));
  api.get("/report/:id", h(async (req, res) => {
    const r = report(db, req.user, req.params.id, req.query), name = `REAP-${r.title}-${r.from}-to-${r.to}`;
    if (req.query.format) audit(db, rec.actorName(req.user), "export", "report", r.id, { from: r.from, to: r.to });
    if (req.query.format === "xlsx") return send(res, `${name}.xlsx`, XLSX, toXlsx(reportSheets(r)));
    if (req.query.format === "csv") return send(res, `${name}.csv`, "text/csv; charset=utf-8", toCsv(reportSheets(r).flatMap((s) => [[s.name], ...s.rows, []])));
    res.json(r);
  }));
  // Reports the Executive Director has approved for the board: a fixed copy, so the numbers can't shift afterwards.
  const board = ["board", "ed"];
  api.get("/board-reports", asyncJson((req) => { if (!board.includes(req.user.role)) throw new UserError("Your role doesn't include that.", 403, "forbidden"); return { reports: db.prepare("SELECT id, title, period, shared_by, at FROM board_reports ORDER BY id DESC").all() }; }));
  api.get("/board-reports/:id", asyncJson((req) => { if (!board.includes(req.user.role)) throw new UserError("Your role doesn't include that.", 403, "forbidden"); const r = db.prepare("SELECT body FROM board_reports WHERE id = ?").get(Number(req.params.id) || 0); if (!r) throw notFound("Report not found."); return JSON.parse(r.body); }));
  api.post("/board-reports", asyncJson((req) => { if (req.user.role !== "ed") throw new UserError("Only the Executive Director can share reports with the board.", 403, "forbidden"); const r = report(db, req.user, String(req.body?.id || ""), req.body || {}); db.prepare("INSERT INTO board_reports (title, period, body, shared_by, at) VALUES (?,?,?,?,?)").run(r.title, `${r.from} to ${r.to}`, JSON.stringify({ ...r, approved_by: req.user.name }), req.user.name, r.made_at); audit(db, rec.actorName(req.user), "share_with_board", "report", r.id, { from: r.from, to: r.to }); notify(db, { roles: ["board"], text: `New approved report: ${r.title}`, link: "board" }); return { ok: true }; }));

  /* ---------- records ---------- */
  const query = (q) => ({ q: String(q.q || ""), status: String(q.status || ""), archived: q.archived === "1", sort: String(q.sort || ""), dir: String(q.dir || ""), limit: q.limit, offset: q.offset, from: String(q.from || ""), to: String(q.to || ""), ref: Object.fromEntries(Object.entries(q).filter(([k]) => k.startsWith("by_")).map(([k, v]) => [k.slice(3), v])) });
  api.get("/options/:c", asyncJson((req) => ({ options: rec.options(db, req.user, req.params.c, String(req.query.q || "")) })));
  api.get("/r/:c", asyncJson((req) => rec.list(db, req.user, req.params.c, { ...query(req.query), limit: Math.min(Number(req.query.limit) || 50, 200) })));
  api.get("/r/:c/export", h(async (req, res) => { const x = rec.exportRows(db, req.user, req.params.c, query(req.query)), name = `REAP-${x.title}-${today()}`; if (req.query.format === "csv") send(res, `${name}.csv`, "text/csv; charset=utf-8", toCsv([x.head, ...x.body])); else send(res, `${name}.xlsx`, XLSX, toXlsx([{ name: x.title, rows: [x.head, ...x.body] }])); }));
  api.get("/r/:c/template", h(async (req, res) => { const c = rec.collection(req.params.c); if (!rec.importable(req.user, c)) throw new UserError("Your role doesn't include that.", 403, "forbidden"); send(res, `REAP-${c.label}-template.csv`, "text/csv; charset=utf-8", toCsv([c.fields.filter((f) => !f.system && f.type !== "image").map((f) => f.label + (f.required ? " *" : ""))])); }));
  api.post("/r/:c/import", express.text({ type: "text/csv", limit: "2mb" }), asyncJson((req) => rec.importRows(db, cfg, req.user, req.params.c, parseCsv(typeof req.body === "string" ? req.body : ""), req.query.save !== "1")));
  api.post("/r/:c", asyncJson((req, res) => { const r = rec.create(db, cfg, req.user, req.params.c, req.body || {}); res.status(201); return { record: r }; }));
  api.get("/r/:c/:id", asyncJson((req) => ({ record: { ...rec.get(db, req.user, req.params.c, req.params.id), _files: files.listAttachments(db, req.params.c, req.params.id) } })));
  api.patch("/r/:c/:id", asyncJson((req) => ({ record: rec.update(db, cfg, req.user, req.params.c, req.params.id, req.body || {}) })));
  api.post("/r/:c/:id/archive", asyncJson((req) => rec.setArchived(db, req.user, req.params.c, req.params.id, req.body?.on !== false)));
  api.post("/r/:c/:id/do/:action", asyncJson((req) => ({ record: rec.act(db, cfg, req.user, req.params.c, req.params.id, req.params.action, req.body || {}) })));
  api.get("/attendance/:id", asyncJson((req) => rec.attendanceSheet(db, req.user, req.params.id)));
  api.put("/attendance/:id", asyncJson((req) => rec.saveAttendance(db, req.user, req.params.id, req.body?.people)));

  /* ---------- files on records ---------- */
  const recordFor = (req, cid, id, write) => { const c = rec.collection(cid); if (!rec.canRead(req.user, c)) throw notFound("Not found."); const r = rec.fetchRow(db, req.user, c, id); if (write && (c.attach === false || !(rec.can(req.user, c, "u") || rec.can(req.user, c, "c")) || r.status === "anonymised")) throw new UserError("You can't add files to this record.", 403, "forbidden"); return r; };
  api.post("/r/:c/:id/files", upload.single("file"), asyncJson(async (req, res) => { const r = recordFor(req, req.params.c, req.params.id, true); await files.addAttachment(db, cfg, req.user, req.params.c, r.id, req.file); audit(db, rec.actorName(req.user), "attach_file", req.params.c, r.id, ""); res.status(201); return { files: files.listAttachments(db, req.params.c, r.id) }; }));
  api.get("/files/:id", h(async (req, res) => { const a = files.getAttachment(db, req.params.id); recordFor(req, a.collection, a.record_id, false); res.set({ "Content-Type": a.mime, "Content-Disposition": `${a.mime === "image/jpeg" ? "inline" : "attachment"}; filename="${a.name}"`, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" }); res.sendFile(files.filePath(cfg, a), { cacheControl: false }); }));
  api.delete("/files/:id", asyncJson((req) => { const a = files.getAttachment(db, req.params.id), r = recordFor(req, a.collection, a.record_id, true); const c = COLLECTIONS[a.collection]; if (c.posted || (c.lock || []).includes(r.status) || (a.created_by !== req.user.id && !rec.can(req.user, c, "a"))) throw new UserError("You can't remove this file.", 403, "forbidden"); files.removeAttachment(db, cfg, a); audit(db, rec.actorName(req.user), "remove_file", a.collection, r.id, ""); return { ok: true }; }));

  /* ---------- sales: the same orders and products the website uses ---------- */
  const sale = (u, what) => (SALES[u.role] || []).includes(what), need = (what) => (req, res, next) => next(sale(req.user, what) ? undefined : new UserError("Your role doesn't include that.", 403, "forbidden"));
  const full = (ref) => { const o = orders.getOrder(db, ref); return { ...o, payments: orderPayments(db, o.id), balance: orderBalance(db, { id: o.id, totals: o.totals }) }; };
  api.get("/orders", need("read"), asyncJson((req) => ({ orders: orders.listOrders(db, { status: String(req.query.status || ""), payment_status: String(req.query.payment_status || ""), q: String(req.query.q || ""), limit: req.query.limit, offset: req.query.offset }).map((o) => ({ ...o, part_paid: ["unpaid", "awaiting_payment", "pay_on_delivery"].includes(o.payment_status) && !!db.prepare("SELECT 1 FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE o.ref = ? LIMIT 1").get(o.ref) })), counts: orders.overview(db).orders_by_status })));
  api.get("/orders/export", need("read"), h(async (req, res) => { if (!["ed", "sales", "finance"].includes(req.user.role)) throw new UserError("Your role doesn't include that.", 403, "forbidden"); const list = db.prepare("SELECT ref FROM orders ORDER BY id DESC LIMIT 5000").all().map((r) => full(r.ref)), rows = [["Order", "Date", "Customer", "Phone", "Customer type", "Channel", "Status", "Payment", "Items", "Total", "Still owed"], ...list.map((o) => [o.ref, o.created_at.slice(0, 10), o.customer_name, o.phone, o.customer_type, o.source, o.status, o.payment_status, o.items.map((i) => `${i.quantity} ${i.name}`).join("; "), Object.entries(o.totals).map(([c, v]) => `${c} ${v}`).join(" + "), Object.entries(o.balance.due).map(([c, v]) => `${c} ${v}`).join(" + ")])]; audit(db, rec.actorName(req.user), "export", "order", "", { rows: list.length }); send(res, `REAP-orders-${today()}.xlsx`, XLSX, toXlsx([{ name: "Orders", rows }])); }));
  api.post("/orders", need("write"), asyncJson((req, res) => { const b = req.body || {}, source = ["phone", "whatsapp", "in_person"].includes(b.source) ? b.source : "phone", o = orders.createOrder(db, { ...b, delivery_method: b.delivery_method === "pickup" ? "pickup" : "delivery" }, { source, actor: rec.actorName(req.user) }); res.status(201); return { order: full(o.ref) }; }));
  api.get("/orders/:ref", need("read"), asyncJson((req) => ({ order: full(req.params.ref) })));
  api.post("/orders/:ref/status", need("stage"), asyncJson((req) => { const to = String(req.body?.status || ""); if (!sale(req.user, "write") && !["preparing", "ready", "dispatched", "delivered"].includes(to)) throw new UserError("Sales staff confirm and cancel orders.", 403, "forbidden"); if (!sale(req.user, "write") && orders.getOrder(db, req.params.ref).status === "received") throw new UserError("Sales staff need to confirm this order first.", 403, "forbidden"); orders.setStatus(db, req.params.ref, to, { actor: rec.actorName(req.user), note: String(req.body?.note || "").slice(0, 300) }); return { order: full(req.params.ref) }; }));
  api.post("/orders/:ref/total", need("write"), asyncJson((req) => { orders.setAgreedTotal(db, req.params.ref, { [String(req.body?.currency || "USD")]: req.body?.amount }, { actor: rec.actorName(req.user) }); return { order: full(req.params.ref) }; }));
  api.post("/orders/:ref/payments", need("pay"), asyncJson((req) => {
    const actor = rec.actorName(req.user), b = req.body || {}, amount = Math.round(Number(b.amount) * 100) / 100, currency = String(b.currency || ""), method = ["cash", "mobile_money", "bank", "cheque"].includes(b.method) ? b.method : "cash";
    let done = false;
    tx(db, () => {
      const o = orders.getOrder(db, req.params.ref); if (["received", "cancelled"].includes(o.status)) throw new UserError("Payments can be recorded once the order is confirmed."); if (o.needs_quote) throw new UserError("Set the agreed total first."); if (["paid", "refunded", "refund_due"].includes(o.payment_status)) throw new UserError("This order's payment is already settled.");
      const due = orderBalance(db, { id: o.id, totals: o.totals }).due[currency]; if (due === undefined) throw new UserError(`This order is not priced in ${currency || "that currency"}.`); if (!Number.isFinite(amount) || amount <= 0) throw new UserError("Enter the amount received."); if (amount > due) throw new UserError(`Only ${currency} ${due.toFixed(2)} is still owed.`);
      receiveForOrder(db, o, { amount, currency, method, reference: String(b.reference || "").slice(0, 60), actor }, req.user.id); db.prepare("INSERT INTO order_events (order_id, at, actor, type, detail) VALUES (?,?,?,?,?)").run(o.id, new Date().toISOString(), actor, "payment_received", `${currency} ${amount.toFixed(2)}`); audit(db, actor, "payment_received", "order", o.ref, { amount, currency });
      done = Object.values(orderBalance(db, { id: o.id, totals: o.totals }).due).every((v) => v <= 0);
    });
    if (done) orders.confirmPayment(db, req.params.ref, {}, { actor }); return { order: full(req.params.ref) };
  }));
  api.post("/orders/:ref/payment/confirm", need("pay"), asyncJson((req) => { const o = orders.getOrder(db, req.params.ref); if (o.status === "received" || o.needs_quote) throw new UserError("Confirm the order and its total first."); orders.confirmPayment(db, req.params.ref, { note: String(req.body?.note || "") }, { actor: rec.actorName(req.user) }); return { order: full(req.params.ref) }; }));
  api.post("/orders/:ref/payment/reject", need("pay"), asyncJson((req) => { orders.rejectPayment(db, req.params.ref, String(req.body?.reason || ""), { actor: rec.actorName(req.user) }); return { order: full(req.params.ref) }; }));
  api.post("/orders/:ref/refunded", need("refund"), asyncJson((req) => { orders.markRefunded(db, req.params.ref, { actor: rec.actorName(req.user) }); return { order: full(req.params.ref) }; }));
  api.get("/products", need("read"), asyncJson((req) => ({ products: products.listAdmin(db, { q: String(req.query.q || ""), archived: req.query.archived === "1" }), categories: getSettings(db).categories })));
  api.post("/products", need("products"), asyncJson((req, res) => { res.status(201); return { product: products.createProduct(db, cfg.dataDir, req.body || {}, rec.actorName(req.user)) }; }));
  api.patch("/products/:id", need("products"), asyncJson((req) => ({ product: products.updateProduct(db, cfg.dataDir, req.params.id, req.body || {}, rec.actorName(req.user)) })));
  api.post("/products/:id/archive", need("products"), asyncJson((req) => ({ product: (req.body?.on === false ? products.restoreProduct : products.archiveProduct)(db, req.params.id, rec.actorName(req.user)) })));
  api.get("/messages", need("write"), asyncJson((req) => ({ enquiries: enquiries.listEnquiries(db, { status: String(req.query.status || "") }) })));
  api.post("/messages/:id", need("write"), asyncJson((req) => enquiries.setEnquiryStatus(db, req.params.id, String(req.body?.status || ""), rec.actorName(req.user))));
  api.post("/uploads", upload.single("photo"), asyncJson(async (req, res) => { if (!sale(req.user, "products") && !rec.can(req.user, COLLECTIONS.posts, "c")) throw new UserError("Your role doesn't include that.", 403, "forbidden"); if (req.file?.size > MAX_UPLOAD_BYTES) throw new UserError("That photo is too large. Please use one under 6 MB."); res.status(201); return { path: await saveImage(cfg.dataDir, req.file?.buffer) }; }));

  /* ---------- administration ---------- */
  const role = (...r) => (req, res, next) => next(r.includes(req.user.role) ? undefined : new UserError("Your role doesn't include that.", 403, "forbidden"));
  api.get("/admin/users", role("admin", "ed"), asyncJson(() => ({ users: auth.listUsers(db), roles: Object.entries(ROLES).map(([id, r]) => ({ id, ...r })), matrix: MATRIX })));
  api.post("/admin/users", role("admin"), asyncJson((req, res) => { res.status(201); return auth.createUser(db, req.user, req.body || {}); }));
  api.patch("/admin/users/:id", role("admin"), asyncJson((req) => ({ user: auth.updateUser(db, req.user, req.params.id, req.body || {}) })));
  api.post("/admin/users/:id/reset", role("admin"), asyncJson((req) => auth.resetUser(db, req.user, req.params.id, { mfa: req.body?.mfa === true })));
  api.get("/admin/activity", role("admin", "ed"), asyncJson((req) => { const q = `%${String(req.query.q || "").slice(0, 60)}%`; return { activity: db.prepare("SELECT id, at, actor, action, entity, entity_id FROM audit_log WHERE (actor LIKE ? OR action LIKE ? OR entity LIKE ?) AND id < ? ORDER BY id DESC LIMIT 100").all(q, q, q, Number(req.query.before) || 1e15) }; }));
  api.get("/admin/settings", role("admin", "ed"), asyncJson(() => { const s = getSettings(db); return { portal: portalSettings(db), website: { whatsapp_number: s.whatsapp_number, contact_email: s.contact_email, hours: s.hours, delivery_info: s.delivery_info, payment_methods: s.payment_methods }, roles: Object.entries(ROLES).map(([id, r]) => [id, r.label]), backup: { encrypted: !!cfg.backupKey }, email: mailStatus(db) }; }));
  api.post("/admin/email/test", role("admin"), asyncJson(async (req) => { if (!mailOn(db)) throw new UserError("Email isn't set up on the server yet."); if (!limiter.take("mailtest", 5, 3600_000)) throw new UserError("Please wait before sending another test.", 429, "rate_limited"); if (!queueMail(db, req.user.email, "Test message from the REAP portal", "Email from the REAP portal is working.")) throw new UserError("Too many emails went to your address today. Try again tomorrow."); await sendWaiting(db); return mailStatus(db); }));
  // Approval limits are a management decision, so only the Executive Director changes them; the administrator handles the rest.
  api.put("/admin/settings", role("admin", "ed"), asyncJson((req) => {
    const p = req.body?.portal || {}, st = db.prepare("INSERT INTO portal_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"), edOnly = ["approval_usd", "approval_lrd", "sales_target_usd", "retention_years"], changed = [], before = portalSettings(db);
    for (const [k, v] of Object.entries(p)) {
      if (!Object.hasOwn(PORTAL_DEFAULTS, k)) throw new UserError("Unknown setting."); if (JSON.stringify(before[k]) === JSON.stringify(v)) continue; if (edOnly.includes(k) !== (req.user.role === "ed")) throw new UserError(edOnly.includes(k) ? "Only the Executive Director can change approval limits, targets and retention." : "Only the platform administrator can change this.", 403, "forbidden");
      if (k === "mfa_roles") { if (!Array.isArray(v) || !v.includes("admin") || v.some((r) => !Object.hasOwn(ROLES, r))) throw new UserError("Administrators always need extra verification."); } else if (typeof v !== "number" || !Number.isFinite(v) || v < (k === "retention_years" ? 1 : 0) || v > 1e9) throw new UserError("Enter a number from 0 up."); st.run(k, JSON.stringify(v)); changed.push(k);
    }
    if (req.body?.website) { if (req.user.role !== "admin") throw new UserError("Only the platform administrator can change this.", 403, "forbidden"); const w = Object.fromEntries(["whatsapp_number", "contact_email", "hours", "delivery_info", "payment_methods"].filter((k) => req.body.website[k] !== undefined).map((k) => [k, req.body.website[k]])); changed.push(...saveSettings(db, w).changed); }
    audit(db, rec.actorName(req.user), "update", "settings", "", { changed }); return { ok: true };
  }));
  api.get("/admin/backups", role("admin"), asyncJson(() => ({ backups: backup.listBackups(db), encrypted: !!cfg.backupKey, separate_disk: !!cfg.backupDir })));
  api.post("/admin/backups", role("admin"), asyncJson((req) => { if (!limiter.take("backup", 6, 3600_000)) throw new UserError("Please wait before making another backup.", 429, "rate_limited"); const b = backup.makeBackup(db, cfg, "manual"); audit(db, rec.actorName(req.user), "backup", "system", b.id, ""); return { backup: b }; }));
  api.post("/admin/backups/:id/test", role("admin"), asyncJson((req) => { const b = backup.backupFile(db, cfg, req.params.id), r = backup.verifyBackup(b.path, cfg.backupKey); db.prepare("UPDATE backups SET verified = ? WHERE id = ?").run(r.ok ? 1 : 0, b.id); audit(db, rec.actorName(req.user), "backup_tested", "system", b.id, r); return r; }));
  api.get("/admin/backups/:id/file", role("admin"), h(async (req, res) => { const b = backup.backupFile(db, cfg, req.params.id); if (!b.encrypted) throw new UserError("Only encrypted backups can be downloaded. Set BACKUP_KEY on the server first."); audit(db, rec.actorName(req.user), "backup_downloaded", "system", b.id, ""); res.set({ "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${b.file}"` }); res.sendFile(b.path); }));
  api.get("/admin/export-all", role("ed"), h(async (req, res) => { const sheets = []; for (const c of Object.values(COLLECTIONS)) if (rec.can(req.user, c, "x")) { const x = rec.exportRows(db, req.user, c.id, {}); if (x.body.length) sheets.push({ name: x.title, rows: [x.head, ...x.body] }); } send(res, `REAP-all-records-${today()}.xlsx`, XLSX, toXlsx(sheets.length ? sheets : [{ name: "Empty", rows: [["No records yet"]] }])); }));
  api.use((req, res) => res.status(404).json({ error: "Not found", code: "not_found" }));

  const pages = express.Router();
  pages.use((req, res, next) => { res.set({ "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "X-Frame-Options": "DENY", "Cache-Control": "no-cache" }); next(); }, express.static(path.join(here, "..", "..", "portal"), { index: "index.html", dotfiles: "deny", cacheControl: false }));
  return { api, pages };
}

/** News, events, page text and newsletter sign-up for the public website. Only what has been published. */
export function publicContent(router, { db, limiter, ipKey, asyncJson }) {
  const shape = (p, body) => ({ id: p.id, kind: p.kind, title: p.title, summary: p.summary || "", image: p.image, event_date: p.event_date, event_place: p.event_place, published_at: p.published_at, ...(body ? { body: p.body } : {}) });
  const live = "status = 'published' AND archived_at IS NULL";
  router.get("/public/posts", asyncJson(() => ({ posts: db.prepare(`SELECT * FROM p_posts WHERE ${live} ORDER BY published_at DESC LIMIT 60`).all().map((p) => shape(p)) })));
  router.get("/public/posts/:id", asyncJson((req) => { const p = db.prepare(`SELECT * FROM p_posts WHERE id = ? AND ${live}`).get(Number(req.params.id) || 0); if (!p) throw notFound("That story is not on the website."); return { post: shape(p, true) }; }));
  router.get("/public/texts", asyncJson(() => ({ texts: Object.fromEntries(db.prepare("SELECT slot, content FROM p_site_texts WHERE archived_at IS NULL").all().map((t) => [t.slot, t.content])) })));
  // Only partners who agreed to be named, and only their name and type.
  router.get("/public/partners", asyncJson(() => ({ partners: db.prepare("SELECT name, kind FROM p_donors WHERE public_ok = 1 AND archived_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 200").all() })));
  router.post("/public/subscribe", asyncJson((req, res) => {
    if (!limiter.take(`sub:${ipKey(req)}`, 6, 3600_000)) throw new UserError("Please try again later.", 429, "rate_limited"); const email = String(req.body?.email || "").trim().toLowerCase(), name = String(req.body?.name || "").trim().slice(0, 120), t = new Date().toISOString();
    if (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError("Please enter a valid email address."); db.prepare("INSERT OR IGNORE INTO p_subscribers (email, name, created_at, updated_at) VALUES (?,?,?,?)").run(email, name, t, t); res.status(201); return { ok: true };
  }));
}
