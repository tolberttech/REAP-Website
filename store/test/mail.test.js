import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { startServer } from "./helpers.js";
import { sendWaiting, staffDigests, mailStatus, queueMail } from "../src/mail.js";

// A tiny mail server: keeps what it receives, and can be told to refuse.
const box = []; let refuse = false, smtp, s;
before(async () => {
  smtp = net.createServer((c) => { let data = null, buf = ""; c.on("error", () => {}); c.write("220 test\r\n"); c.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\r\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (data !== null) { if (l === ".") { box.push(data); data = null; c.write("250 ok\r\n"); } else data += `${l}\n`; } else if (/^RCPT/i.test(l) && refuse) c.write("550 no such address buyer@example.org\r\n"); else if (/^DATA/i.test(l)) { data = ""; c.write("354 go\r\n"); } else if (/^QUIT/i.test(l)) c.end("221 bye\r\n"); else c.write("250 ok\r\n"); } }); });
  await new Promise((r) => smtp.listen(0, "127.0.0.1", r));
  s = await startServer({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.address().port), MAIL_FROM: "REAP <shop@reap.test>", SITE_URL: "https://site.test", PORTAL_URL: "https://portal.test", AUTO_BACKUP: "0" });
  await s.login();
});
after(async () => { await s.stop(); smtp.close(); });
const text = (m) => m.replace(/=\n/g, "").replace(/=3D/g, "=");
const order = (email, name = "Click evil.test now") => s.pub("POST", "/api/public/orders", { customer: { name, phone: "0770111222", email }, delivery: { method: "pickup" }, items: [{ product_id: s.db.prepare("SELECT id FROM products WHERE name = 'Mail crop'").get().id, quantity: 1 }], notes: "SECRET NOTE" });

test("customers hear about their order, without anything they typed", async () => {
  assert.equal((await s.call("POST", "/admin/api/products", { json: { name: "Mail crop", category: "crops", unit: "kg", price: 3, currency: "USD", availability: "available", visible: true } })).status, 201);
  const r = await order("buyer@example.org"); assert.equal(r.status, 201); assert.equal(await sendWaiting(s.db), 1);
  const m = text(box.at(-1)); assert.match(m, /To: buyer@example\.org/); assert.match(m, new RegExp(r.data.order.ref)); assert.match(m, /https:\/\/site\.test\/track-order\.html\?ref=OR-/); assert.ok(!/evil|SECRET|0770111222/.test(m));
  assert.equal(s.db.prepare("SELECT body FROM emails ORDER BY id DESC LIMIT 1").get().body, "");
  await order(""); await order("a@b.co\r\nBcc: x@y.zz"); assert.equal(await sendWaiting(s.db), 0);
});

test("a refused message is tried again later and its address is kept out of the error", async () => {
  refuse = true; await order("buyer@example.org"); assert.equal(await sendWaiting(s.db), 0); const st = mailStatus(s.db); assert.equal(st.waiting, 1); assert.ok(st.last_error && !st.last_error.includes("buyer@example.org"));
  refuse = false; assert.equal(await sendWaiting(s.db), 0); s.db.prepare("UPDATE emails SET next_at = at").run(); assert.equal(await sendWaiting(s.db), 1); assert.equal(mailStatus(s.db).last_error, "");
});

test("one address can't be flooded", () => { let n = 0; for (let i = 0; i < 30; i++) if (queueMail(s.db, "flood@example.org", "x", "y")) n++; assert.equal(n, 12); s.db.prepare("DELETE FROM emails").run(); });

test("staff get one short digest that says nothing about the notices, and can switch it off", async () => {
  const u = s.db.prepare("SELECT id FROM users LIMIT 1").get().id, old = (min) => new Date(Date.now() - min * 60_000).toISOString(), add = (min) => s.db.prepare("INSERT INTO notifications (user_id, at, text) VALUES (?,?,?)").run(u, old(min), "Payment to Musu Kollie");
  s.db.prepare("DELETE FROM notifications").run(); add(1); assert.equal(staffDigests(s.db), 0); add(30); assert.equal(staffDigests(s.db), 1); assert.equal(staffDigests(s.db), 0);
  await sendWaiting(s.db); assert.match(text(box.at(-1)), /1 unread notice[\s\S]*https:\/\/portal\.test\/portal\//); assert.ok(!/Musu/.test(box.at(-1)));
  s.db.prepare("UPDATE users SET digest_at = ?").run(old(300)); s.db.prepare("DELETE FROM notifications").run(); add(400); assert.equal(staffDigests(s.db), 0); add(60); assert.equal(staffDigests(s.db), 1);
  s.db.prepare("UPDATE users SET digest_at = NULL, email_notices = 0").run(); assert.equal(staffDigests(s.db), 0);
});

test("without email settings nothing is stored; partners are public only if they agreed", async () => {
  const x = await startServer({ AUTO_BACKUP: "0" });
  try {
    assert.equal(queueMail(x.db, "a@example.org", "x", "y"), false); assert.equal(x.db.prepare("SELECT COUNT(*) AS n FROM emails").get().n, 0);
    const add = x.db.prepare("INSERT INTO p_donors (name, kind, email, public_ok, created_at, updated_at) VALUES (?,?,?,?,'t','t')"); add.run("Named Church", "church", "p@example.org", 1); add.run("Private Giver", "individual", "q@example.org", 0);
    assert.deepEqual((await x.pub("GET", "/api/public/partners")).data, { partners: [{ name: "Named Church", kind: "church" }] });
  } finally { await x.stop(); }
});
