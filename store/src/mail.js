import nodemailer from "nodemailer";

/**
 * Email is optional: nothing is written or sent until SMTP_HOST and MAIL_FROM are set.
 * Messages are saved with the change that caused them and sent in the background, so a slow
 * or broken mail server never holds up an order. They carry no names, addresses or amounts of staff records.
 */
const mailers = new WeakMap(); // one per database
const now = () => new Date().toISOString();
const MAX_TRIES = 6, DAY = 86400_000, DIGEST_EVERY = 4 * 3600_000;
const line = (s, n) => String(s).replace(/[\r\n\t]+/g, " ").trim().slice(0, n);

export function startMail(db, cfg) {
  db.exec(`CREATE TABLE IF NOT EXISTS emails (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, sent_at TEXT, error TEXT NOT NULL DEFAULT '')`);
  const have = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!have.includes("email_notices")) db.exec("ALTER TABLE users ADD COLUMN email_notices INTEGER NOT NULL DEFAULT 1");
  if (!have.includes("digest_at")) db.exec("ALTER TABLE users ADD COLUMN digest_at TEXT");
  const m = cfg.mail; if (!m?.host || !m.from || cfg.demo) return;
  const local = ["localhost", "127.0.0.1", "::1"].includes(m.host);
  const transport = nodemailer.createTransport({
    host: m.host, port: m.port, secure: m.port === 465, requireTLS: !local && m.port !== 465, auth: m.user ? { user: m.user, pass: m.pass } : undefined,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, disableFileAccess: true, disableUrlAccess: true,
  });
  mailers.set(db, { transport, cfg, busy: false });
}
export const mailOn = (db) => mailers.has(db);

/** Queues one message. Does nothing when email is off. An address gets at most `perDay` messages in 24 hours. */
export function queueMail(db, to, subject, body, { perDay = 12 } = {}) {
  if (!mailOn(db) || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to || "")) return false;
  const addr = to.toLowerCase(), t = now();
  if (db.prepare("SELECT COUNT(*) AS n FROM emails WHERE to_addr = ? AND at > ?").get(addr, new Date(Date.now() - DAY).toISOString()).n >= perDay) return false;
  db.prepare("INSERT INTO emails (at, to_addr, subject, body, next_at) VALUES (?,?,?,?,?)").run(t, addr, line(subject, 150), body, t);
  return true;
}

/** Sends what is waiting. After a failure it tries again later: 5, 10, 20, 40, 80 minutes. */
export async function sendWaiting(db) {
  const m = mailers.get(db); if (!m || m.busy) return 0;
  m.busy = true; let sent = 0;
  try {
    for (const e of db.prepare("SELECT * FROM emails WHERE sent_at IS NULL AND tries < ? AND next_at <= ? ORDER BY id LIMIT 20").all(MAX_TRIES, now())) {
      let error = "";
      try { await m.transport.sendMail({ from: m.cfg.mail.from, replyTo: m.cfg.mail.replyTo || undefined, to: { name: "", address: e.to_addr }, subject: e.subject, text: e.body }); } catch (err) { error = line(err.message, 200) || "failed"; }
      if (mailers.get(db) !== m) return sent; // the server is stopping
      if (error) { console.error(`[store] email ${e.id} not sent: ${hide(error, e.to_addr)}`); db.prepare("UPDATE emails SET tries = tries + 1, error = ?, next_at = ? WHERE id = ?").run(hide(error, e.to_addr), new Date(Date.now() + 5 * 60_000 * 2 ** e.tries).toISOString(), e.id); }
      else { sent++; db.prepare("UPDATE emails SET sent_at = ?, body = '', error = '' WHERE id = ?").run(now(), e.id); }
    }
  } finally { m.busy = false; }
  return sent;
}
const hide = (s, addr) => s.split(addr).join("[address]");
export function stopMail(db) { mailers.get(db)?.transport.close(); mailers.delete(db); }
export function purgeMail(db) { db.prepare("DELETE FROM emails WHERE at < ?").run(new Date(Date.now() - 30 * DAY).toISOString()); }
export function mailStatus(db) {
  const c = (w) => db.prepare(`SELECT COUNT(*) AS n FROM emails WHERE ${w}`).get().n;
  return { on: mailOn(db), waiting: c(`sent_at IS NULL AND tries < ${MAX_TRIES}`), failed: c(`sent_at IS NULL AND tries >= ${MAX_TRIES}`), last_error: db.prepare("SELECT error FROM emails WHERE sent_at IS NULL AND error != '' ORDER BY id DESC LIMIT 1").get()?.error || "" };
}

const END = "\n\nREAP, Restoration of Educational Advancement Programs\nBentol City, Montserrado County, Liberia";
const ORDER = {
  received: (o) => [`We have your order request ${o.ref}`, "Thank you. REAP has your order request. We'll contact you to confirm stock, price and delivery. Please don't pay anything yet."],
  confirmed: (o) => [`Order ${o.ref} is confirmed`, "REAP has confirmed your order."],
  ready: (o) => (o.delivery_method === "pickup" ? [`Order ${o.ref} is ready to collect`, "Your order is ready to collect."] : null),
  dispatched: (o) => (o.delivery_method === "pickup" ? null : [`Order ${o.ref} is on the way`, "Your order is on the way."]),
  cancelled: (o) => [`Order ${o.ref} was cancelled`, "This order was cancelled. If that's a surprise, please contact REAP."],
  paid: (o) => [`Payment received for order ${o.ref}`, "Thank you. REAP has received your payment."],
};
/** Tells a customer who gave an email address what happened to their order. What they typed (name, notes) is never repeated, so the form can't be used to send someone else's words. */
export function orderMail(db, o, step) {
  if (!mailOn(db) || !o.email) return;
  const m = ORDER[step]?.(o); if (!m) return;
  const items = JSON.parse(o.items_json).map((i) => `  ${i.quantity} x ${i.name} (${i.unit})`).join("\n");
  const total = o.needs_quote ? "REAP will confirm the price" : Object.entries(JSON.parse(o.totals_json)).map(([c, v]) => `${c} ${Number(v).toFixed(2)}`).join(" + ");
  const site = mailers.get(db).cfg.siteUrl;
  queueMail(db, o.email, m[0], `${m[1]}\n\nOrder ${o.ref}\n${items}\nTotal: ${total}${site ? `\n\nFollow your order (you need the phone number you ordered with):\n${site}/track-order.html?ref=${o.ref}` : ""}\n\nIf you didn't order from REAP, you can ignore this message.${END}`);
}

/** One short email about unread notices, at most every four hours. It says how many, never what they are about. */
export function staffDigests(db) {
  if (!mailOn(db)) return 0;
  const portal = mailers.get(db).cfg.portalUrl, old = new Date(Date.now() - 10 * 60_000).toISOString(), cut = new Date(Date.now() - DIGEST_EVERY).toISOString(); let n = 0;
  for (const u of db.prepare("SELECT id, email, digest_at FROM users WHERE active = 1 AND email_notices = 1 AND (digest_at IS NULL OR digest_at < ?)").all(cut)) {
    const c = db.prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM notifications WHERE user_id = ? AND read_at IS NULL AND at < ?").get(u.id, old);
    if (!c.n || (u.digest_at && !db.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND read_at IS NULL AND at < ? AND at > ? LIMIT 1").get(u.id, old, new Date(Date.parse(u.digest_at) - 10 * 60_000).toISOString()))) continue;
    if (queueMail(db, u.email, `${c.n} unread notice${c.n === 1 ? "" : "s"} in the REAP portal`, `You have ${c.n} unread notice${c.n === 1 ? "" : "s"} in the REAP staff portal. Sign in to read ${c.n === 1 ? "it" : "them"}.${portal ? `\n\n${portal}/portal/` : ""}\n\nYou can switch these emails off under My account.${END}`)) { n++; db.prepare("UPDATE users SET digest_at = ? WHERE id = ?").run(now(), u.id); }
  }
  return n;
}
