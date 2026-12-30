import express from "express";
import multer from "multer";
import compression from "compression";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { openDb, audit } from "./db.js";
import { UserError } from "./errors.js";
import { hashPassword, verifyPassword, checkPasswordStrength, signSession, readSession, parseCookies, createLimiter, sha, normalizePhone } from "./security.js";
import { getSettings, saveSettings, publicSettings } from "./settings.js";
import * as products from "./products.js";
import * as orders from "./orders.js";
import * as enquiries from "./enquiries.js";
import { prepareForCount, saveImage, MAX_UPLOAD_BYTES, UPLOAD_PATH_RE, uploadExists } from "./images.js";
import { seedProducts } from "./seed.js";
import { createLlm, describeLlmError, LlmError } from "./chat/llm.js";
import { readAloud, purgeVoiceCache, listen } from "./chat/voice.js";
import { runTurn, customerChatsToday, purgeOldChats, loadHistory } from "./chat/engine.js";
import { listPending, resolvePending } from "./chat/admin-tools.js";
import { parseToolCall } from "./chat/engine.js";

import { portalRoutes, publicContent, firstAdmin, sendReminders } from "./portal/routes.js";
import { backupIfDue } from "./portal/backup.js";
import { purgeSessions } from "./portal/auth.js";

import { startMail, stopMail, sendWaiting, staffDigests, purgeMail } from "./mail.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SESSION_MS = 12 * 3600_000;

export async function createApp(cfg) {
  const db = openDb(cfg.dataDir);
  startMail(db, cfg);
  const limiter = createLimiter();
  const llm = createLlm(cfg);
  const secret = cfg.sessionSecret || crypto.randomBytes(32).toString("hex");
  if (!cfg.sessionSecret) console.warn("[store] SESSION_SECRET is not set: admin sessions will end whenever the server restarts.");

  // First run: create the admin account.
  if (!db.prepare("SELECT 1 FROM admin WHERE id = 1").get()) {
    let pw = cfg.adminPassword;
    if (!pw) {
      if (cfg.production) throw new Error("ADMIN_PASSWORD must be set for the first start.");
      pw = crypto.randomBytes(9).toString("base64url");
      console.warn(`[store] No ADMIN_PASSWORD set. Temporary admin password for this new database: ${pw}`);
    }
    checkPasswordStrength(pw);
    db.prepare("INSERT INTO admin (id, password_hash, pw_version, updated_at) VALUES (1, ?, 1, ?)").run(hashPassword(pw), new Date().toISOString());
  }
  await seedProducts(db, cfg.dataDir);
  firstAdmin(db, cfg);
  purgeOldChats(db); purgeVoiceCache(cfg.dataDir);

  const app = express();
  app.disable("x-powered-by");
  if (cfg.trustProxy) app.set("trust proxy", 1);
  app.use(express.json({ limit: "100kb" }));
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  const ipKey = (req) => sha(`${req.ip}|${secret}`).slice(0, 16);
  const asyncJson = (fn) => async (req, res, next) => { try { res.json(await fn(req, res)); } catch (e) { next(e); } };

  /* ------------------------------ uploads (photos) ------------------------------ */
  app.use("/uploads", express.static(path.join(cfg.dataDir, "uploads"), {
    index: false, dotfiles: "deny", maxAge: "365d", immutable: true,
    setHeaders: (res) => { res.setHeader("Cross-Origin-Resource-Policy", "cross-origin"); res.setHeader("Content-Type", "image/jpeg"); },
  }));

  /* ------------------------------ public API (used by the website) ------------------------------ */
  const publicApi = express.Router();
  publicApi.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && cfg.allowedOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type"); res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS"); res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  const chatAvailable = () => !!llm;
  publicApi.get("/public/config", asyncJson(() => publicSettings(getSettings(db), chatAvailable())));
  publicApi.get("/public/products", asyncJson(() => ({ products: products.listPublic(db) })));

  publicApi.post("/public/orders", asyncJson((req, res) => {
    if (!limiter.take(`order:${ipKey(req)}`, cfg.orderLimitPerHour, 3600_000)) throw new UserError("Too many orders from this connection. Please try again later or contact REAP.", 429, "rate_limited");
    const b = req.body || {}, c = b.customer || {}, d = b.delivery || {};
    const o = orders.createOrder(db, {
      customer_name: c.name, phone: c.phone, email: c.email, customer_type: c.type,
      delivery_method: d.method === "pickup" ? "pickup" : "delivery", address: d.address, needed_when: d.when, call_time: d.call_time,
      notes: b.notes, items: b.items,
    }, { source: "website", actor: "customer (website)" });
    res.status(201);
    return { order: { ...orders.customerView(o), customer_name: o.customer_name }, whatsapp_number: getSettings(db).whatsapp_number };
  }));
  // Customers prove it is their order with the reference AND the phone number used. Wrong guesses are limited.
  const verifyOrder = (req) => {
    if (limiter.count(`lookup:${ipKey(req)}`, 3600_000) >= 8) throw new UserError("Too many unsuccessful lookups. Please wait a while or contact REAP on WhatsApp.", 429, "rate_limited");
    try { return orders.getOrderForCustomer(db, req.body?.ref, req.body?.phone); }
    catch (e) { if (e instanceof UserError && e.status === 404) limiter.record(`lookup:${ipKey(req)}`); throw e; }
  };
  const payLimit = (req) => { if (!limiter.take(`pay:${ipKey(req)}`, 30, 3600_000)) throw new UserError("Too many payment steps from this connection. Please try again later or contact REAP.", 429, "rate_limited"); };
  publicApi.post("/public/orders/lookup", asyncJson((req) => ({ order: orders.customerView(verifyOrder(req)) })));
  publicApi.post("/public/orders/payment/options", asyncJson((req) => { const o = verifyOrder(req); return { order: orders.customerView(o), payment: orders.paymentOptions(db, o.ref) }; }));
  publicApi.post("/public/orders/payment/method", asyncJson((req) => { const o = verifyOrder(req); payLimit(req); const r = orders.choosePaymentMethod(db, o.ref, String(req.body?.method_id || ""), { actor: "customer (website)" }); return { payment_status: r.payment_status, payment_method: r.payment_method }; }));
  publicApi.post("/public/orders/payment/reference", asyncJson((req) => {
    const o = verifyOrder(req); payLimit(req);
    const r = orders.submitPaymentReference(db, o.ref, { method_id: String(req.body?.method_id || ""), reference: req.body?.reference, amount: req.body?.amount }, { actor: "customer (website)" });
    return { payment_status: r.payment_status, message: "Thank you. REAP will check your payment and update your order. It is not confirmed until then." };
  }));
  publicApi.post("/public/enquiries", asyncJson((req, res) => {
    if (!limiter.take(`enq:${ipKey(req)}`, 6, 3600_000)) throw new UserError("Too many messages from this connection. Please try again later.", 429, "rate_limited");
    const r = enquiries.createEnquiry(db, req.body || {}, { source: "website" }); res.status(201); return { ok: true, id: r.id };
  }));
  publicApi.post("/chat", asyncJson(async (req) => {
    const s = getSettings(db);
    if (!llm || !s.chat_enabled) throw new UserError("The chat assistant is not available right now. Please use the order form or WhatsApp.", 503, "chat_unavailable");
    if (!limiter.take(`chat:${ipKey(req)}`, cfg.chatRatePer5Min, 300_000)) throw new UserError("You're sending messages very quickly. Please wait a moment.", 429, "rate_limited");
    if (customerChatsToday(db) >= cfg.customerDailyLimit) throw new UserError("Our chat assistant is very busy today. Please use the order form or WhatsApp and the team will help you.", 503, "chat_busy");
    const conv = typeof req.body?.conversation_id === "string" ? req.body.conversation_id : undefined;
    const out = await runTurn({ db, cfg, llm, kind: "customer", conversationId: conv, text: req.body?.message, ctx: { db, dataDir: cfg.dataDir, limiter, ipKey: ipKey(req) } });
    if (out.conversation_id) db.prepare("UPDATE chat_conversations SET ip_hash = ? WHERE id = ? AND ip_hash = ''").run(ipKey(req), out.conversation_id);
    return { conversation_id: out.conversation_id, reply: out.reply };
  }));
  // Read an answer aloud. Only text the assistant actually said in this conversation (or the greeting) is read,
  // so nobody can use the store's credit as a free text-to-speech service.
  publicApi.post("/public/speak", async (req, res, next) => {
    try {
      const s = getSettings(db);
      if (!llm || !s.chat_enabled || !s.voice_enabled) throw new UserError("Voice is not available right now.", 503, "voice_unavailable");
      if (!limiter.take(`speak:${ipKey(req)}`, 20, 600_000)) throw new UserError("Please wait a little before listening to more answers.", 429, "rate_limited");
      const text = typeof req.body?.text === "string" ? req.body.text : "", conv = typeof req.body?.conversation_id === "string" ? req.body.conversation_id : "";
      const known = text === s.bot_greeting || (conv && db.prepare("SELECT 1 FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.conversation_id = ? AND c.kind = 'customer' AND m.role = 'assistant' AND m.content = ? LIMIT 1").get(conv, text));
      if (!text || !known) throw new UserError("I can only read out answers from this chat.", 400, "bad_request");
      const out = await readAloud({ llm, cfg, text, voice: s.voice_name, accent: s.voice_accent });
      res.set({ "Content-Type": out.type, "Cache-Control": "private, max-age=3600", "Content-Length": out.audio.length }).end(out.audio);
    } catch (e) { next(e); }
  });
  // Spoken question: the recording is the request body; the answer is just the words, which the visitor can edit before sending.
  publicApi.post("/public/transcribe", express.raw({ type: () => true, limit: "4mb" }), async (req, res, next) => {
    try {
      const s = getSettings(db);
      if (!llm || !s.chat_enabled || !s.voice_input) throw new UserError("Voice questions are not available right now. Please type your question.", 503, "voice_unavailable");
      if (!limiter.take(`listen:${ipKey(req)}`, 20, 600_000)) throw new UserError("Please wait a little before asking more spoken questions.", 429, "rate_limited");
      res.json({ text: await listen({ llm, cfg, audio: req.body, type: req.headers["content-type"] }) });
    } catch (e) { next(e); }
  });
  publicContent(publicApi, { db, limiter, ipKey, asyncJson });
  app.use("/api", publicApi);
  app.get("/api/health", (req, res) => res.json({ ok: true, chat: !!llm }));

  /* ------------------------------ admin API ------------------------------ */
  const adminApi = express.Router();
  const cookieOpts = (maxAge) => `; Path=/admin; HttpOnly; SameSite=Strict${cfg.secureCookies ? "; Secure" : ""}; Max-Age=${Math.floor(maxAge / 1000)}`;
  const pwVersion = () => db.prepare("SELECT pw_version FROM admin WHERE id = 1").get().pw_version;

  adminApi.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    // Browsers can't send this custom header cross-site without a CORS preflight, which admin routes never allow.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("x-reap-admin") !== "1") return next(new UserError("Missing request header.", 403, "forbidden"));
    next();
  });
  adminApi.post("/login", asyncJson((req, res) => {
    const key = `login:${ipKey(req)}`;
    if (limiter.count(key, 900_000) >= 8) throw new UserError("Too many sign-in attempts. Please wait 15 minutes.", 429, "rate_limited");
    const pw = String(req.body?.password || "");
    const row = db.prepare("SELECT password_hash, pw_version FROM admin WHERE id = 1").get();
    if (!pw || !verifyPassword(pw, row.password_hash)) { limiter.record(key); audit(db, "anonymous", "login_failed", "admin", "", ""); throw new UserError("That password isn't right.", 401, "unauthorized"); }
    limiter.reset(key);
    res.setHeader("Set-Cookie", `reap_admin=${signSession(secret, { exp: Date.now() + SESSION_MS, v: row.pw_version })}${cookieOpts(SESSION_MS)}`);
    audit(db, "admin", "login", "admin", "", "");
    return { ok: true };
  }));
  adminApi.post("/logout", (req, res) => { res.setHeader("Set-Cookie", `reap_admin=; Expires=Thu, 01 Jan 1970 00:00:00 GMT${cookieOpts(0)}`); res.json({ ok: true }); });

  adminApi.use((req, res, next) => {
    const s = readSession(secret, parseCookies(req.headers.cookie).reap_admin);
    if (!s || s.v !== pwVersion()) return next(new UserError("Please sign in.", 401, "unauthorized"));
    next();
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  adminApi.get("/me", asyncJson(() => ({ ok: true, chat: !!llm, ai: llm?.state || null, overview: orders.overview(db) })));
  adminApi.get("/overview", asyncJson(() => orders.overview(db)));

  // products
  adminApi.get("/products", asyncJson((req) => ({ products: products.listAdmin(db, { q: String(req.query.q || ""), archived: req.query.archived === "1", availability: String(req.query.availability || "") }), categories: getSettings(db).categories })));
  adminApi.post("/products", asyncJson((req, res) => { res.status(201); return { product: products.createProduct(db, cfg.dataDir, req.body || {}) }; }));
  adminApi.get("/products/:id", asyncJson((req) => ({ product: products.getProduct(db, req.params.id) })));
  adminApi.patch("/products/:id", asyncJson((req) => ({ product: products.updateProduct(db, cfg.dataDir, req.params.id, req.body || {}) })));
  adminApi.post("/products/:id/archive", asyncJson((req) => ({ product: products.archiveProduct(db, req.params.id) })));
  adminApi.post("/products/:id/restore", asyncJson((req) => ({ product: products.restoreProduct(db, req.params.id) })));
  adminApi.post("/products/:id/delete-forever", asyncJson((req) => { if (req.body?.confirm !== true) throw new UserError("Please confirm."); return products.destroyProduct(db, cfg.dataDir, req.params.id); }));
  adminApi.post("/uploads", upload.single("photo"), asyncJson(async (req, res) => { res.status(201); return { path: await saveImage(cfg.dataDir, req.file?.buffer) }; }));

  // orders
  adminApi.get("/orders", asyncJson((req) => ({ orders: orders.listOrders(db, { status: String(req.query.status || ""), payment_status: String(req.query.payment_status || ""), q: String(req.query.q || ""), limit: req.query.limit, offset: req.query.offset }) })));
  adminApi.get("/orders/:ref", asyncJson((req) => ({ order: orders.getOrder(db, req.params.ref) })));
  adminApi.post("/orders/:ref/status", asyncJson((req) => ({ order: orders.setStatus(db, req.params.ref, String(req.body?.status || ""), { actor: "admin", note: String(req.body?.note || "") }) })));
  adminApi.post("/orders/:ref/total", asyncJson((req) => ({ order: orders.setAgreedTotal(db, req.params.ref, { [String(req.body?.currency || "USD")]: req.body?.amount }) })));
  adminApi.post("/orders/:ref/payment/confirm", asyncJson((req) => ({ order: orders.confirmPayment(db, req.params.ref, { amount: req.body?.amount, note: String(req.body?.note || "") }) })));
  adminApi.post("/orders/:ref/payment/reject", asyncJson((req) => ({ order: orders.rejectPayment(db, req.params.ref, String(req.body?.reason || "")) })));
  adminApi.post("/orders/:ref/refunded", asyncJson((req) => ({ order: orders.markRefunded(db, req.params.ref) })));

  // messages from customers
  adminApi.get("/enquiries", asyncJson((req) => ({ enquiries: enquiries.listEnquiries(db, { status: String(req.query.status || "") }) })));
  adminApi.post("/enquiries/:id/status", asyncJson((req) => enquiries.setEnquiryStatus(db, req.params.id, String(req.body?.status || ""))));

  // settings, password, activity
  adminApi.get("/settings", asyncJson(() => ({ settings: getSettings(db), chat_available: !!llm, ai: { provider: llm?.kind || "off", model: cfg.grandpaModel, ...(llm?.state || {}) } })));
  adminApi.put("/settings", asyncJson((req) => { const r = saveSettings(db, req.body || {}); audit(db, "admin", "settings", "settings", "", r.changed); return { ...r, settings: getSettings(db) }; }));
  adminApi.post("/password", asyncJson((req, res) => {
    const row = db.prepare("SELECT password_hash, pw_version FROM admin WHERE id = 1").get();
    if (!verifyPassword(String(req.body?.current || ""), row.password_hash)) throw new UserError("Your current password isn't right.", 401, "unauthorized");
    checkPasswordStrength(req.body?.next);
    const v = row.pw_version + 1;
    db.prepare("UPDATE admin SET password_hash = ?, pw_version = ?, updated_at = ? WHERE id = 1").run(hashPassword(req.body.next), v, new Date().toISOString());
    audit(db, "admin", "password_changed", "admin", "", "");
    res.setHeader("Set-Cookie", `reap_admin=${signSession(secret, { exp: Date.now() + SESSION_MS, v })}${cookieOpts(SESSION_MS)}`);
    return { ok: true };
  }));
  adminApi.get("/activity", asyncJson((req) => ({ activity: db.prepare("SELECT at, actor, action, entity, entity_id, detail FROM audit_log ORDER BY id DESC LIMIT ?").all(Math.min(Number(req.query.limit) || 30, 100)) })));

  // admin assistant
  adminApi.post("/chat", asyncJson(async (req) => {
    if (!llm) throw new UserError("The assistant needs a GRANDPA_API_KEY on the server. Everything else in the admin panel works without it.", 503, "chat_unavailable");
    if (!limiter.take("adminchat", 60, 300_000)) throw new UserError("Slow down a little: too many messages in a short time.", 429, "rate_limited");
    const imagePaths = (Array.isArray(req.body?.images) ? req.body.images : []).filter((p) => typeof p === "string" && UPLOAD_PATH_RE.test(p) && uploadExists(cfg.dataDir, p)).slice(0, 3);
    return runTurn({ db, cfg, llm, kind: "admin", conversationId: typeof req.body?.conversation_id === "string" ? req.body.conversation_id : undefined, text: req.body?.message, imagePaths, ctx: { db, dataDir: cfg.dataDir, limiter, ipKey: "admin" } });
  }));
  adminApi.get("/chat/history", asyncJson((req) => {
    const id = String(req.query.conversation_id || "");
    const ok = db.prepare("SELECT 1 FROM chat_conversations WHERE id = ? AND kind = 'admin'").get(id);
    if (!ok) return { messages: [], pending: [] };
    return { messages: loadHistory(db, id), pending: listPending(db, id) };
  }));
  adminApi.post("/actions/:id/confirm", asyncJson((req) => resolvePending(db, cfg.dataDir, req.params.id, true)));
  adminApi.post("/actions/:id/cancel", asyncJson((req) => resolvePending(db, cfg.dataDir, req.params.id, false)));
  // Checks the Grandpa AI key and whether it answers in the JSON form the admin assistant needs.
  adminApi.post("/speak", async (req, res, next) => {
    try {
      if (!llm) throw new UserError("Voice needs a GRANDPA_API_KEY on the server.", 503, "chat_unavailable");
      if (!limiter.take("adminspeak", 40, 600_000)) throw new UserError("Slow down a little before listening to more.", 429, "rate_limited");
      const s = getSettings(db);
      const out = await readAloud({ llm, cfg, text: typeof req.body?.text === "string" ? req.body.text : "", voice: s.voice_name, accent: s.voice_accent, countDaily: false });
      res.set({ "Content-Type": out.type, "Content-Length": out.audio.length, "Cache-Control": "private, no-store" }).end(out.audio);
    } catch (e) { next(e); }
  });
  adminApi.post("/transcribe", express.raw({ type: () => true, limit: "4mb" }), async (req, res, next) => {
    try {
      if (!llm) throw new UserError("Voice needs a GRANDPA_API_KEY on the server.", 503, "chat_unavailable");
      if (!limiter.take("adminlisten", 40, 600_000)) throw new UserError("Slow down a little.", 429, "rate_limited");
      res.json({ text: await listen({ llm, cfg, audio: req.body, type: req.headers["content-type"], countDaily: false }) });
    } catch (e) { next(e); }
  });
  // Count things in a photo (stock, animals, crops). The photo is sent for counting and is not kept.
  let countDay = "", countUsed = 0;
  adminApi.post("/count", upload.single("photo"), asyncJson(async (req) => {
    if (!llm) throw new UserError("Counting needs a GRANDPA_API_KEY on the server.", 503, "chat_unavailable");
    const find = String(req.body?.find || "").replace(/\s+/g, " ").trim();
    if (find.length < 2 || find.length > 40 || /[,;\n]/.test(find) || /\band\b|\bor\b/i.test(find)) throw new UserError("Name one kind of thing in a few words, like \"goat\", \"chicken\" or \"rice bag\". A list such as \"goats and chickens\" can't be counted together.");
    if (!limiter.take("admincount", 30, 600_000)) throw new UserError("Please wait a minute before counting more photos.", 429, "rate_limited");
    const day = new Date().toISOString().slice(0, 10); if (countDay !== day) { countDay = day; countUsed = 0; }
    if (countUsed >= cfg.countDailyLimit) throw new UserError("The daily photo-count limit was reached. It resets at midnight UTC.", 429, "count_limit");
    const prepared = await prepareForCount(req.file?.buffer);
    let out; try { out = await llm.findObjects({ image: prepared.dataUrl, find }); } catch (e) { if (e instanceof LlmError) throw new UserError(describeLlmError(e, "admin"), e.status === 429 ? 429 : 502, "count_failed"); throw e; }
    countUsed++;
    audit(db, "admin", "count_photo", "count", find, String(out.count));
    return { find, count: out.count, capped: out.count >= 24, width: prepared.width, height: prepared.height, boxes: out.objects.map((o) => ({ left: o.box.left, top: o.box.top, right: o.box.right, bottom: o.box.bottom, score: o.score })), cost_usd: out.cost_usd };
  }));
  adminApi.post("/chat/test", asyncJson(async () => {
    if (!llm) throw new UserError("No GRANDPA_API_KEY is set on the server.", 503, "chat_unavailable");
    if (!limiter.take("aitest", 6, 300_000)) throw new UserError("Please wait a moment before testing again.", 429, "rate_limited");
    const out = { key_ok: false, answers: false, follows_json: false, info: null, message: "" };
    try { out.info = await llm.keyInfo(); out.key_ok = true; } catch (e) { out.message = describeLlmError(e, "admin"); return out; }
    try {
      const r = await llm.complete({ messages: [{ role: "system", content: 'Reply with ONLY this JSON and nothing else: {"tool":"get_store_overview","input":{}}' }, { role: "user", content: "Run the overview." }], maxTokens: 60, temperature: 0, persona: "business", language: "english" });
      out.answers = true; out.follows_json = parseToolCall(r.text)?.tool === "get_store_overview"; out.sample = r.text.slice(0, 160);
      out.message = out.follows_json ? "Connected. The assistant answers in the form the admin panel needs." : "Connected, but the assistant did not answer in JSON. Customer chat will work; the admin assistant may be unreliable. You can try GRANDPA_ADMIN_MODE=code.";
    } catch (e) { out.message = describeLlmError(e, "admin"); }
    return out;
  }));
  app.use("/admin", (req, res, next) => (cfg.storeAdmin ? next() : res.redirect("/portal/")));
  app.use("/admin/api", adminApi);

  /* ------------------------------ staff portal ------------------------------ */
  const portal = portalRoutes({ db, cfg, limiter, ipKey, asyncJson });
  app.use("/portal", compression());
  app.use("/portal/api", portal.api);
  app.use("/portal", portal.pages);
  if (!cfg.serveSiteDir) app.get("/", (req, res) => res.redirect("/portal/"));

  /* ------------------------------ admin panel (static) ------------------------------ */
  app.use("/admin", (req, res, next) => {
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader("X-Frame-Options", "DENY"); res.setHeader("Cache-Control", "no-cache");
    next();
  }, express.static(path.join(here, "..", "admin"), { index: "index.html", dotfiles: "deny" }));

  /* ------------------------------ optional: also serve the website (previews) ------------------------------ */
  if (cfg.serveSiteDir) {
    // Website and server on one address: the pages connect to this server without editing store-config.js.
    app.get("/assets/js/store-config.js", (req, res) => res.type("js").set("Cache-Control", "no-cache").send("window.REAP_STORE = { api: location.origin };\n"));
    // Only the public parts of the folder are ever served; everything else (this server's code and records included) is not reachable.
    const dir = (d) => express.static(path.join(cfg.serveSiteDir, d), { dotfiles: "deny" });
    app.use("/assets", dir("assets")); app.use("/blog", dir("blog"));
    app.get(["/", "/:page"], (req, res, next) => { const page = req.params.page || "index.html"; if (!/^[a-z0-9-]+\.html$/.test(page)) return next(); res.sendFile(page, { root: cfg.serveSiteDir, dotfiles: "deny" }, (e) => e && next()); });
    // A wrong address gets the website's own "page not found" page.
    app.use((req, res, next) => { if (!["GET", "HEAD"].includes(req.method) || /^\/(api|admin|portal|uploads|health)(\/|$)/.test(req.path) || !req.accepts("html")) return next(); res.status(404).sendFile("404.html", { root: cfg.serveSiteDir }, (e) => e && next()); });
  }

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found", code: "not_found" }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof UserError) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "That file is too large. Photos can be up to 6 MB and documents up to 8 MB." : "The upload failed.", code: "bad_upload" });
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) return res.status(400).json({ error: "That request could not be read.", code: "bad_json" });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "That request is too large.", code: "too_large" });
    console.error("[store] unexpected error:", err);
    res.status(500).json({ error: "Something went wrong on our side. Please try again.", code: "server_error" });
  });

  const daily = () => { purgeOldChats(db); purgeVoiceCache(cfg.dataDir); purgeSessions(db); };
  const hourly = () => { for (const job of [() => sendReminders(db), () => purgeMail(db), () => cfg.autoBackup && backupIfDue(db, cfg)]) try { job(); } catch (e) { console.error("[store] scheduled job failed:", e.message); } };
  const purgeTimer = setInterval(daily, 24 * 3600_000), hourTimer = setInterval(hourly, 3600_000), firstRun = setTimeout(hourly, 10_000);
  const mailTimer = setInterval(() => { try { staffDigests(db); } catch (e) { console.error("[store] email notices failed:", e.message); } sendWaiting(db).catch((e) => console.error("[store] email failed:", e.message)); }, 60_000);
  for (const t of [purgeTimer, hourTimer, firstRun, mailTimer]) t.unref();
  return { app, db, llm, close() { clearInterval(purgeTimer); clearInterval(hourTimer); clearTimeout(firstRun); clearInterval(mailTimer); stopMail(db); try { db.close(); } catch { /* closed */ } } };
}
export { normalizePhone };
