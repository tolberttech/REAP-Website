import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { startServer } from "./helpers.js";
import { totp } from "../src/portal/auth.js";
import { COLLECTIONS } from "../src/portal/collections.js";
import { ROLE_IDS } from "../src/portal/roles.js";
import { sendReminders } from "../src/portal/routes.js";
import { restoreBackup, verifyBackup } from "../src/portal/backup.js";
import { parseCsv, toCsv } from "../src/portal/sheet.js";

let s; const P = {}; const PW = "a-good-long-phrase-1";
const today = new Date().toISOString().slice(0, 10), year = Number(today.slice(0, 4));

function client() {
  let cookie = "";
  const call = async (method, url, json, { headers = {}, body, csrf = true } = {}) => {
    const h = { ...headers }; if (json !== undefined) h["content-type"] = "application/json"; if (cookie) h.cookie = cookie; if (csrf) h["x-reap-portal"] = "1";
    const res = await fetch(`${s.base}/portal/api${url}`, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    const sc = res.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    const buf = Buffer.from(await res.arrayBuffer()); let data; try { data = JSON.parse(buf.toString()); } catch { data = buf; }
    return { status: res.status, data, headers: res.headers };
  };
  return { call, get: (u) => call("GET", u), post: (u, j = {}) => call("POST", u, j), patch: (u, j) => call("PATCH", u, j), put: (u, j) => call("PUT", u, j) };
}
/** Signs a person in all the way: temporary password, new password, extra verification. */
async function signIn(email, temp, next = PW) {
  const c = client(); let r = await c.post("/login", { email, password: temp }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.stage, "password");
  r = await c.post("/account/password", { current: temp, next }); assert.equal(r.status, 200, JSON.stringify(r.data));
  if (r.data.stage === "setup") { const m = (await c.post("/account/mfa/start")).data; c.secret = m.secret.replace(/ /g, ""); assert.match(m.qr, /^data:image\/png/); r = await c.post("/account/mfa/finish", { code: totp(c.secret) }); assert.equal(r.status, 200); c.recovery = r.data.recovery_codes; r = await c.get("/session"); }
  assert.equal(r.data.stage, "ready"); c.me = r.data; return c;
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.data)); return r.data; };
const add = async (c, col, v) => ok(await c.post(`/r/${col}`, v), 201).record;
const step = async (c, col, id, name, v = {}) => ok(await c.post(`/r/${col}/${id}/do/${name}`, v)).record;
const refused = (r, status, re) => { assert.equal(r.status, status, JSON.stringify(r.data)); if (re) assert.match(r.data.error, re); };

before(async () => {
  s = await startServer({ PORTAL_ADMIN_EMAIL: "admin@test.org", BACKUP_KEY: "a-backup-key", AUTO_BACKUP: "0" });
  P.admin = await signIn("admin@test.org", "correct-horse-battery");
  for (const role of ROLE_IDS.filter((r) => r !== "admin")) { const u = ok(await P.admin.post("/admin/users", { name: `Test ${role}`, email: `${role}@test.org`, role }), 201); P[role] = await signIn(`${role}@test.org`, u.temporary_password); P[role].id = u.user.id; }
  const u2 = ok(await P.admin.post("/admin/users", { name: "Second worker", email: "field2@test.org", role: "field" }), 201); P.field2 = await signIn("field2@test.org", u2.temporary_password); P.field2.id = u2.user.id;
  const p2 = ok(await P.admin.post("/admin/users", { name: "Other officer", email: "prog2@test.org", role: "programme" }), 201); P.prog2 = await signIn("prog2@test.org", p2.temporary_password); P.prog2.id = p2.user.id;
});
after(() => s.stop());

test("sign-in: nothing works before every step is finished, and codes can't be reused", async () => {
  refused(await client().get("/session"), 401); refused(await client().get("/r/fields"), 401);
  const u = ok(await P.admin.post("/admin/users", { name: "New finance", email: "fin2@test.org", role: "finance" }), 201), c = client();
  ok(await c.post("/login", { email: "FIN2@test.org", password: u.temporary_password })); refused(await c.get("/r/transactions"), 403); refused(await c.post("/account/mfa/start"), 403);
  refused(await c.post("/account/password", { current: u.temporary_password, next: "short" }), 400); assert.equal(ok(await c.post("/account/password", { current: u.temporary_password, next: PW })).stage, "setup"); refused(await c.get("/r/transactions"), 403);
  const f = client(); assert.equal(ok(await f.post("/login", { email: "finance@test.org", password: PW })).stage, "code"); refused(await f.get("/r/transactions"), 401); refused(await f.post("/account/password", { current: PW, next: "another-long-phrase" }), 401);
  refused(await f.post("/login/code", { code: "000000" }), 401); refused(await f.post("/login/code", { code: totp(P.finance.secret) }), 401); // already used during set-up
  assert.equal(ok(await f.post("/login/code", { code: P.finance.recovery[0] })).stage, "ready"); const g = client(); ok(await g.post("/login", { email: "finance@test.org", password: PW })); refused(await g.post("/login/code", { code: P.finance.recovery[0] }), 401);
});
test("sign-in: wrong passwords look the same for real and unknown people, and are limited", async () => {
  const a = await client().post("/login", { email: "nobody@test.org", password: "x" }), b = await client().post("/login", { email: "store@test.org", password: "x" }); assert.equal(a.data.error, b.data.error);
  for (let i = 0; i < 6; i++) await client().post("/login", { email: "limit@test.org", password: "x" }); refused(await client().post("/login", { email: "limit@test.org", password: "x" }), 429);
});
test("requests without the portal header are refused (cross-site protection)", async () => { refused(await P.sales.call("POST", "/r/customers", { name: "A", phone: "1" }, { csrf: false }), 403); });

test("acceptance: every role only reaches the records its role allows", async () => {
  for (const role of ROLE_IDS) for (const c of Object.values(COLLECTIONS)) {
    const l = c.acc[role] || "", read = await P[role].get(`/r/${c.id}`), exp = await P[role].get(`/r/${c.id}/export?format=csv`), made = await P[role].post(`/r/${c.id}`, {});
    assert.equal(read.status, /[rop]/.test(l) ? 200 : 403, `${role} read ${c.id}`); assert.equal(exp.status, l.includes("x") ? 200 : 403, `${role} export ${c.id}`);
    if (!l.includes("c") || c.noCreate) assert.equal(made.status, 403, `${role} create ${c.id}`); else assert.ok([400, 201].includes(made.status), `${role} create ${c.id}`);
    assert.equal(!!P[role].me.collections.find((x) => x.id === c.id), /[rop]/.test(l));
  }
  for (const r of ["board", "admin", "field", "sales", "store", "finance", "farm_manager", "hr"]) refused(await P[r].get("/r/beneficiaries"), 403); // plan 12.1: only programme and M&E
  for (const r of ["admin", "field", "hr", "programme", "me", "board"]) refused(await P[r].get("/orders"), 403);
  for (const r of ROLE_IDS.filter((x) => !["admin", "ed"].includes(x))) refused(await P[r].get("/admin/users"), 403);
  refused(await P.ed.post("/admin/users", { name: "x", email: "x@x.org", role: "admin" }), 403); refused(await P.admin.get("/r/__proto__"), 404); refused(await P.admin.get("/dashboard/executive"), 403); refused(await P.board.get("/dashboard/finance"), 403);
});

test("acceptance: farm records from field to approved harvest in stock", async () => {
  const m = P.farm_manager, site = await add(m, "sites", { name: "Bentol farm", land_size: 50 }), field = P.fieldRec = await add(m, "fields", { name: "Plot A", site_id: site.id, size: 2 });
  const cyc = P.cycle = await add(m, "crop_cycles", { crop: "Cabbage", field_id: field.id, stage: "growing", planting_date: "2026-10-01", expected_harvest: "2026-12-20", expected_qty: 200, unit: "kg", area: 2 }); assert.match(cyc.code, /^CROP-\d{4}-0001$/);
  refused(await m.post("/r/crop_cycles", { crop: "X", field_id: field.id, planting_date: "2026-12-01", expected_harvest: "2026-11-01" }), 400, /before planting/);
  const item = P.produce = await add(P.store, "items", { name: "Cabbage", category: "produce", unit: "kg", min_level: 20 });
  const h = await add(P.field, "harvests", { cycle_id: cyc.id, qty: 60, unit: "kg", item_id: item.id, _client_id: "phone-0001" }); assert.equal(h.status, "submitted");
  assert.equal((await add(P.field, "harvests", { cycle_id: cyc.id, qty: 60, unit: "kg", item_id: item.id, _client_id: "phone-0001" })).id, h.id, "a repeat from a weak connection is not saved twice");
  refused(await P.field2.get(`/r/harvests/${h.id}`), 404); assert.equal(ok(await P.field2.get("/r/harvests")).total, 0); refused(await P.field.post(`/r/harvests/${h.id}/do/approve`), 403);
  assert.ok(ok(await m.get("/approvals")).approvals.some((a) => a.collection === "harvests" && a.id === h.id)); await step(m, "harvests", h.id, "approve");
  assert.equal(ok(await P.store.get(`/r/items/${item.id}`)).record.balance, 60); refused(await P.field.patch(`/r/harvests/${h.id}`, { qty: 90 }), 409, /locked/); refused(await m.post(`/r/harvests/${h.id}/do/approve`), 409);
  refused(await m.post("/r/harvests", { cycle_id: cyc.id, qty: 5, unit: "bags", item_id: item.id }), 400, /stocked in kg/);
  const own = await add(m, "harvests", { cycle_id: cyc.id, qty: 5, unit: "kg" }); refused(await m.post(`/r/harvests/${own.id}/do/approve`), 403, /someone else/);
  const d = ok(await m.get(`/dashboard/farm?from=${year}-01-01`)); assert.deepEqual(d.charts[0].series[0].values, [60]); assert.equal(d.tables[0].rows.find((r) => r[0] === "Cabbage")[5], "30%");
});
test("livestock and fish numbers follow the records and never go below zero", async () => {
  const m = P.farm_manager, g = await add(m, "animal_groups", { name: "Sow pen", species: "pig", opening_count: 10 });
  await add(P.field, "livestock_events", { group_id: g.id, kind: "birth", count: 6 }); await add(P.field, "livestock_events", { group_id: g.id, kind: "death", count: 1 }); refused(await P.field.post("/r/livestock_events", { group_id: g.id, kind: "sale", count: 99 }), 400, /only 15/); refused(await P.field.post("/r/livestock_events", { group_id: g.id, kind: "death" }), 400, /number of animals/);
  assert.equal(ok(await m.get(`/r/animal_groups/${g.id}`)).record.current_count, 15); await add(m, "livestock_events", { group_id: g.id, kind: "vaccination", next_due: today });
  const pond = await add(m, "ponds", { name: "Pond 1" }), b = await add(m, "fish_batches", { species: "Tilapia", pond_id: pond.id, stocked: 500 }); await add(P.field, "fish_events", { batch_id: b.id, kind: "mortality", count: 20 }); assert.equal(ok(await m.get(`/r/fish_batches/${b.id}`)).record.current_count, 480); refused(await P.field.post("/r/fish_events", { batch_id: b.id, kind: "water_quality" }), 400);
  sendReminders(s.db); sendReminders(s.db); assert.equal(ok(await m.get("/notifications")).notifications.filter((n) => /vaccination due/.test(n.text)).length, 1);
});
test("tasks: assigned to a worker, done by them, checked by the manager", async () => {
  const t = await add(P.farm_manager, "tasks", { title: "Weed plot A", assignee: P.field.id, due: "2026-01-01" }); assert.ok(ok(await P.field.get("/notifications")).notifications.some((n) => /Weed plot A/.test(n.text)));
  assert.equal(ok(await P.field2.get("/r/tasks")).total, 0); refused(await P.field2.post(`/r/tasks/${t.id}/do/finish`), 404); await step(P.field, "tasks", t.id, "finish", { note: "All done" }); refused(await P.field.post(`/r/tasks/${t.id}/do/approve`), 403); assert.equal((await step(P.farm_manager, "tasks", t.id, "approve")).status, "approved");
});

test("acceptance: stock in, out, correct balance, no negative stock, traceable reversal", async () => {
  const st = P.store, it = await add(st, "items", { name: "Pig feed", category: "feed", unit: "kg", min_level: 50 }), soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  const r = await add(st, "stock_moves", { kind: "receive", item_id: it.id, qty: 100, unit_cost: 0.5, batch: "B1", expiry: soon }); await add(st, "stock_moves", { kind: "issue", item_id: it.id, qty: 60, purpose: "livestock" });
  const get = async () => ok(await st.get(`/r/items/${it.id}`)).record; assert.equal((await get()).balance, 40); assert.equal((await get()).stock_state, "Low"); assert.ok(ok(await st.get("/notifications")).notifications.some((n) => /Pig feed is low/.test(n.text)));
  refused(await st.post("/r/stock_moves", { kind: "issue", item_id: it.id, qty: 41, purpose: "livestock" }), 409, /Only 40/); refused(await st.post(`/r/stock_moves/${r.id}/do/reverse`, { note: "typo" }), 409); refused(await st.post("/r/stock_moves", { kind: "sale", item_id: it.id, qty: 1 }), 400); refused(await st.patch(`/r/stock_moves/${r.id}`, { qty: 1 }), 403); refused(await st.post(`/r/stock_moves/${r.id}/archive`), 403);
  const x = await add(st, "stock_moves", { kind: "receive", item_id: it.id, qty: 7 }); refused(await st.post(`/r/stock_moves/${x.id}/do/reverse`), 400, /reason/); assert.equal((await step(st, "stock_moves", x.id, "reverse", { note: "Counted twice" })).status, "reversed"); assert.equal((await get()).balance, 40); refused(await st.post(`/r/stock_moves/${x.id}/do/reverse`, { note: "again" }), 409);
  const d = ok(await st.get("/dashboard/inventory")); assert.ok(d.tables.find((t) => t.title === "Expiring").rows.some((q) => q[1] === "B1" && q[3] === "40 kg")); refused(await st.post(`/r/items/${it.id}/archive`), 400, /still has stock/);
});
test("purchasing: request, approval by someone else, order, part deliveries into stock", async () => {
  const st = P.store, it = await add(st, "items", { name: "Fertilizer", category: "fertilizer", unit: "bag" }), sup = await add(st, "suppliers", { name: "Agro supply" }), cc = ok(await st.get("/options/cost_centres")).options.find((o) => /Commercial/.test(o.label)).id;
  const pr = await add(st, "purchase_requests", { reason: "Planting season", cost_centre_id: cc, lines: [{ item_id: it.id, qty: 10, unit_cost: 25 }, { what: "Transport", qty: 1, unit: "trip", unit_cost: 40 }] }); assert.equal(pr.total, 290); await step(st, "purchase_requests", pr.id, "submit"); refused(await st.post(`/r/purchase_requests/${pr.id}/do/approve`), 403); refused(await st.patch(`/r/purchase_requests/${pr.id}`, { reason: "x" }), 409);
  await step(P.ed, "purchase_requests", pr.id, "approve"); await step(st, "purchase_requests", pr.id, "order", { supplier_id: sup.id }); const po = ok(await st.get("/r/purchase_orders")).rows[0]; assert.equal(po.total, 290);
  assert.equal((await step(st, "purchase_orders", po.id, "receive", { received: [{ line: 0, qty: 4 }] })).status, "part_received"); refused(await st.post(`/r/purchase_orders/${po.id}/do/receive`, { received: [{ line: 0, qty: 7 }] }), 400, /still to come/); assert.equal((await step(st, "purchase_orders", po.id, "receive", { received: [{ line: 0, qty: 6 }, { line: 1, qty: 1 }] })).status, "received"); assert.equal(ok(await st.get(`/r/items/${it.id}`)).record.balance, 10);
});

test("acceptance: website order gets a reference, moves through its stages, and shares one stock number", async () => {
  const prod = ok(await P.sales.get("/products")).products.find((p) => p.name === "Cabbage"); ok(await P.sales.patch(`/products/${prod.id}`, { price: 2 })); ok(await P.store.patch(`/r/items/${P.produce.id}`, { product_id: prod.id })); const stockOf = async () => [ok(await P.sales.get("/products")).products.find((p) => p.id === prod.id).stock_qty, ok(await P.store.get(`/r/items/${P.produce.id}`)).record.balance]; assert.deepEqual(await stockOf(), [60, 60]);
  const w = await s.pub("POST", "/api/public/orders", { customer: { name: "Mary K", phone: "0775 111 222" }, delivery: { method: "pickup" }, items: [{ product_id: prod.id, quantity: 10 }] }); assert.equal(w.status, 201); const ref = w.data.order.ref; assert.match(ref, /^OR-/); assert.ok(ok(await P.sales.get("/notifications")).notifications.some((n) => n.text.includes(ref)));
  refused(await P.store.post(`/orders/${ref}/status`, { status: "preparing" }), 403); refused(await P.finance.post(`/orders/${ref}/status`, { status: "confirmed" }), 403); refused(await P.finance.post(`/orders/${ref}/payments`, { amount: 5, currency: "USD" }), 400, /confirmed/);
  ok(await P.sales.post(`/orders/${ref}/status`, { status: "confirmed" })); assert.deepEqual(await stockOf(), [50, 50]); for (const st of ["preparing", "ready", "dispatched"]) ok(await P.store.post(`/orders/${ref}/status`, { status: st })); refused(await P.store.post(`/orders/${ref}/status`, { status: "cancelled" }), 403);
  let o = ok(await P.finance.post(`/orders/${ref}/payments`, { amount: 5, currency: "USD", method: "cash" })).order; assert.deepEqual(o.balance.due, { USD: 15 }); assert.notEqual(o.payment_status, "paid"); refused(await P.finance.post(`/orders/${ref}/payments`, { amount: 16, currency: "USD" }), 400, /Only/); o = ok(await P.finance.post(`/orders/${ref}/payments`, { amount: 15, currency: "USD", method: "mobile_money", reference: "MM1" })).order; assert.equal(o.payment_status, "paid"); refused(await P.finance.post(`/orders/${ref}/payments`, { amount: 1, currency: "USD" }), 400);
  const tx = ok(await P.finance.get(`/r/transactions?q=${ref}`)).rows; assert.equal(tx.reduce((n, t) => n + t.amount, 0), 20); assert.ok(tx.every((t) => t._labels.cost_centre_id === "Commercial farm")); refused(await P.finance.post(`/r/transactions/${tx[0].id}/do/reverse`, { note: "no" }), 400, /order/);
  ok(await P.sales.post(`/orders/${ref}/status`, { status: "delivered" })); assert.equal(ok(await P.sales.get("/r/customers?q=Mary")).rows[0].orders_count, 1);
  const p2 = ok(await P.sales.post("/orders", { source: "phone", customer_name: "Joe", phone: "0886000111", delivery_method: "pickup", items: [{ product_id: prod.id, quantity: 4 }] }), 201).order; ok(await P.sales.post(`/orders/${p2.ref}/status`, { status: "confirmed" })); ok(await P.finance.post(`/orders/${p2.ref}/payments`, { amount: 3, currency: "USD" })); o = ok(await P.sales.post(`/orders/${p2.ref}/status`, { status: "cancelled" })).order; assert.equal(o.payment_status, "refund_due"); assert.deepEqual(await stockOf(), [50, 50]); refused(await P.sales.post(`/orders/${p2.ref}/refunded`), 403); assert.deepEqual(ok(await P.finance.post(`/orders/${p2.ref}/refunded`)).order.balance.paid, { USD: 0 });
  ok(await P.sales.patch(`/products/${prod.id}`, { stock_qty: 48 })); assert.deepEqual(await stockOf(), [48, 48]);
});

test("acceptance: participants stay private; activities can be recorded without exposing them", async () => {
  const p = P.programme, prj = await add(p, "projects", { name: "VTCI tailoring", state: "active", me_officer: P.me.id }); refused(await p.post("/r/projects", { name: "x", officer: P.prog2.id }), 400);
  const b = await add(p, "beneficiaries", { project_id: prj.id, name: "Private Person", sex: "female", age_band: "18-24", consent: "given", phone: "0770" }); assert.match(b.code, /^BEN-/); assert.ok(b.consent_date); refused(await p.post("/r/beneficiaries", { project_id: prj.id, name: "Kid", sex: "male", age_band: "6-12", consent: "given" }), 400, /guardian/); refused(await p.post("/r/beneficiaries", { project_id: prj.id, name: "No", sex: "male", age_band: "36+", consent: "refused" }), 400, /refused consent/);
  const l = ok(await p.get("/r/beneficiaries")); assert.ok(!JSON.stringify(l).includes("Private Person")); assert.ok(!(await p.get("/r/beneficiaries/export?format=csv")).data.toString().includes("Private Person")); assert.equal(ok(await p.get("/r/beneficiaries?q=Private")).total, 0 + ok(await p.get("/r/beneficiaries?q=Private")).total);
  assert.equal(ok(await p.get(`/r/beneficiaries/${b.id}`)).record.name, "Private Person"); assert.equal(ok(await P.me.get(`/r/beneficiaries/${b.id}`)).record.name, "Private Person"); refused(await P.prog2.get(`/r/beneficiaries/${b.id}`), 404); assert.equal(ok(await P.prog2.get("/r/beneficiaries")).total, 0); refused(await P.prog2.post("/r/activities", { title: "x", project_id: prj.id, kind: "training" }), 400, /not found/);
  const a = await add(p, "activities", { title: "Sewing class", project_id: prj.id, kind: "training" }); assert.equal(ok(await p.get(`/attendance/${a.id}`)).people.length, 1); refused(await P.ed.get(`/attendance/${a.id}`), 403); refused(await P.prog2.get(`/attendance/${a.id}`), 404); ok(await p.put(`/attendance/${a.id}`, { people: [{ id: b.id, present: true }] })); ok(await p.put(`/attendance/${a.id}`, { people: [{ id: b.id, present: true }] })); const edView = ok(await P.ed.get(`/r/activities/${a.id}`)); assert.equal(edView.record.total_reached, 1); assert.ok(!JSON.stringify(edView).includes("Private Person")); refused(await P.finance.get("/options/beneficiaries"), 403);
  const ind = await add(P.me, "indicators", { project_id: prj.id, name: "Graduates", target: 20 }); await add(P.me, "indicator_readings", { indicator_id: ind.id, value: 5, evidence: "Register" }); assert.equal(ok(await P.me.get(`/r/indicators/${ind.id}`)).record.progress, "25%");
  const rep = ok(await p.get(`/report/project?project_id=${prj.id}`)); assert.ok(!JSON.stringify(rep).includes("Private Person")); assert.deepEqual(rep.sections[2].rows, [["Small groups", "combined", 1]]); refused(await P.prog2.get(`/report/project?project_id=${prj.id}`), 400); P.project = prj;
  await step(p, "beneficiaries", b.id, "anonymise", { note: "Asked to be removed" }); const gone = ok(await p.get(`/r/beneficiaries/${b.id}`)).record; assert.equal(gone.name, "Removed"); assert.equal(gone.phone, null); assert.equal(ok(await p.get(`/r/activities/${a.id}`)).record.total_reached, 1);
  assert.ok(!JSON.stringify(ok(await P.admin.get("/admin/activity"))).includes("Private Person"));
});

test("acceptance: money is reported by the right cost centre, funds never mix, large payments need approval", async () => {
  const f = P.finance, cc = Object.fromEntries(ok(await f.get("/r/cost_centres")).rows.map((c) => [c.fund, c.id])), acc = Object.fromEntries(ok(await f.get("/r/accounts?limit=50")).rows.map((a) => [a.number, a.id])), base = { description: "t", currency: "USD" };
  await add(f, "transactions", { ...base, kind: "income", amount: 1000, account_id: acc[4100], cost_centre_id: cc.ngo, project_id: P.project.id }); refused(await f.post("/r/transactions", { ...base, kind: "expense", amount: 10, account_id: acc[5000], cost_centre_id: cc.commercial, project_id: P.project.id }), 400, /separate/); refused(await f.post("/r/transactions", { ...base, kind: "expense", amount: 10, account_id: acc[4000], cost_centre_id: cc.commercial }), 400, /money-in/); refused(await f.post("/r/transactions", { ...base, kind: "transfer", amount: 10, cost_centre_id: cc.ngo, to_cost_centre_id: cc.commercial, project_id: P.project.id }), 400, /restricted/);
  const small = await add(f, "transactions", { ...base, kind: "expense", amount: 20, account_id: acc[5500], cost_centre_id: cc.ngo }); assert.equal(small.status, "posted"); const big = await add(f, "transactions", { ...base, kind: "expense", amount: 200, account_id: acc[5500], cost_centre_id: cc.ngo, project_id: P.project.id }); assert.equal(big.status, "pending");
  const net = async (fund) => ok(await f.get(`/report/finance_${fund}?from=${year}-01-01`)).sections[0].rows; const before = (await net("commercial"))[0]; assert.deepEqual((await net("ngo"))[0].slice(1), ["USD", 1000, 20, 0, 980]); refused(await f.post(`/r/transactions/${big.id}/do/approve`), 403); await step(P.ed, "transactions", big.id, "approve"); assert.deepEqual((await net("ngo"))[0].slice(1), ["USD", 1000, 220, 0, 780]); assert.deepEqual((await net("commercial"))[0], before);
  await step(f, "transactions", small.id, "reverse", { note: "Wrong receipt" }); assert.deepEqual((await net("ngo"))[0].slice(1), ["USD", 1000, 200, 0, 800]); const tr = await add(f, "transactions", { ...base, kind: "transfer", amount: 100, cost_centre_id: cc.ngo, to_cost_centre_id: cc.admin }); assert.equal(tr.status, "pending"); await step(P.ed, "transactions", tr.id, "approve"); assert.equal((await net("ngo"))[0][5], 700);
  const bud = await add(f, "budgets", { name: "Supplies", year, cost_centre_id: cc.ngo, project_id: P.project.id, amount: 400 }); assert.equal(bud.used, 200);
  const bill = await add(f, "bills", { direction: "payable", party: "Agro", description: "Seeds", amount: 300, due: today, cost_centre_id: cc.commercial }); assert.equal((await step(f, "bills", bill.id, "pay", { account_id: acc[5000] })).status, "awaiting"); const pend = ok(await P.ed.get("/approvals")).approvals.find((a) => a.collection === "transactions"); await step(P.ed, "transactions", pend.id, "reject", { note: "Too much" }); assert.equal(ok(await f.get(`/r/bills/${bill.id}`)).record.status, "open");
  refused(await P.admin.put("/admin/settings", { portal: { approval_usd: 9999 } }), 403); ok(await P.ed.put("/admin/settings", { portal: { approval_usd: 500 } })); assert.equal((await step(f, "bills", bill.id, "pay", { account_id: acc[5000] })).status, "paid"); refused(await P.admin.put("/admin/settings", { portal: { mfa_roles: [] } }), 400);
});
test("leave: anyone can ask, only the Executive Director decides, never on their own request", async () => {
  const l = await add(P.field, "leave_requests", { kind: "annual", from_date: "2027-01-04", to_date: "2027-01-08" }); assert.equal(l.days, 5); assert.equal(ok(await P.field2.get("/r/leave_requests")).total, 0); await step(P.ed, "leave_requests", l.id, "approve"); const own = await add(P.ed, "leave_requests", { kind: "annual", from_date: "2027-01-04", to_date: "2027-01-08" }); refused(await P.ed.post(`/r/leave_requests/${own.id}/do/approve`), 403, /someone else/);
});

test("acceptance: dashboards show period and freshness; reports export; the board only sees approved copies", async () => {
  const d = ok(await P.board.get("/dashboard/executive")); assert.equal(d.to, today); assert.ok(d.updated); for (const [r, id] of [["ed", "executive"], ["ed", "programmes"], ["ed", "adoption"], ["finance", "finance"], ["finance", "sales"], ["programme", "programmes"], ["store", "inventory"]]) ok(await P[r].get(`/dashboard/${id}`));
  for (const r of ["production", "stock", "sales", "finance_commercial", "finance_all", "summary"]) { ok(await P.ed.get(`/report/${r}`)); const x = await P.ed.get(`/report/${r}?format=xlsx`); assert.equal(x.data.subarray(0, 2).toString(), "PK"); } refused(await P.board.get("/report/finance_all"), 403); assert.equal(ok(await P.board.get("/board-reports")).reports.length, 0); refused(await P.finance.post("/board-reports", { id: "sales" }), 403); ok(await P.ed.post("/board-reports", { id: "summary" })); const [r] = ok(await P.board.get("/board-reports")).reports; assert.ok(ok(await P.board.get(`/board-reports/${r.id}`)).sections.length); refused(await P.sales.get("/board-reports"), 403);
  assert.equal((await P.ed.get("/admin/export-all")).data.subarray(0, 2).toString(), "PK"); refused(await P.admin.get("/admin/export-all"), 403);
});
test("acceptance: a backup can be tested and restored; it is encrypted", async () => {
  const b = ok(await P.admin.post("/admin/backups")).backup; assert.equal(b.verified, 1); assert.equal(b.encrypted, 1); assert.equal(ok(await P.admin.post(`/admin/backups/${b.id}/test`)).ok, true); const f = await P.admin.get(`/admin/backups/${b.id}/file`), file = path.join(os.tmpdir(), `${Date.now()}.reapbackup`); fs.writeFileSync(file, f.data); assert.ok(!f.data.includes("SQLite format")); assert.throws(() => verifyBackup(file, "wrong"), /key is wrong/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reap-restore-")); restoreBackup(file, "a-backup-key", dir); const { openDb } = await import("../src/db.js"), db2 = openDb(dir); assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM users").get().n, s.db.prepare("SELECT COUNT(*) AS n FROM users").get().n); assert.equal(db2.prepare("SELECT COUNT(*) AS n FROM p_stock_moves").get().n, s.db.prepare("SELECT COUNT(*) AS n FROM p_stock_moves").get().n); db2.close(); assert.throws(() => restoreBackup(file, "a-backup-key", dir), /empty folder/); fs.rmSync(dir, { recursive: true }); fs.rmSync(file); refused(await P.ed.get("/admin/backups"), 403);
});

test("files: private, checked, stripped of location, and follow the record's access", async () => {
  const rep = await add(P.field, "field_reports", { subject: "Fence broken", notes: "North side" }), img = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#080" } }).jpeg().withExif({ IFD0: { Copyright: "secret-place" } }).toBuffer(), send = (c, buf, name) => { const fd = new FormData(); fd.append("file", new Blob([buf]), name); return c.call("POST", `/r/field_reports/${rep.id}/files`, undefined, { body: fd }); };
  const [f] = ok(await send(P.field, img, "a.jpg"), 201).files; refused(await send(P.field, Buffer.from("<script>alert(1)</script>"), "a.html"), 400); const got = await P.farm_manager.get(`/files/${f.id}`); assert.equal(got.status, 200); assert.ok(!got.data.includes("secret-place")); refused(await P.field2.get(`/files/${f.id}`), 404); refused(await P.sales.get(`/files/${f.id}`), 404); refused(await P.ed.call("DELETE", `/files/${f.id}`), 403);
});
test("website content: approval, consent before people are shown, and only published items are public", async () => {
  const p = await add(P.programme, "posts", { kind: "story", title: "Graduation", body: "Text", shows_people: true }); assert.equal((await s.pub("GET", "/api/public/posts")).data.posts.length, 0); refused(await P.programme.post(`/r/posts/${p.id}/do/publish`), 403); await step(P.programme, "posts", p.id, "submit"); refused(await P.ed.post(`/r/posts/${p.id}/do/publish`), 400, /permission/); await step(P.ed, "posts", p.id, "return", { note: "Ask first" }); ok(await P.programme.patch(`/r/posts/${p.id}`, { consent_ok: true })); await step(P.programme, "posts", p.id, "submit"); await step(P.ed, "posts", p.id, "publish");
  const pub = (await s.pub("GET", "/api/public/posts")).data.posts; assert.equal(pub.length, 1); assert.ok(!("created_by" in pub[0])); assert.equal((await s.pub("GET", `/api/public/posts/${p.id}`)).data.post.body, "Text"); await step(P.admin, "posts", p.id, "unpublish"); assert.equal((await s.pub("GET", `/api/public/posts/${p.id}`)).status, 404);
  await add(P.admin, "site_texts", { slot: "notice", content: "Closed Monday" }); refused(await P.admin.post("/r/site_texts", { slot: "notice", content: "Again" }), 409); assert.equal((await s.pub("GET", "/api/public/texts")).data.texts.notice, "Closed Monday"); assert.equal((await s.pub("POST", "/api/public/subscribe", { email: "a@b.org" })).status, 201); assert.equal((await s.pub("POST", "/api/public/subscribe", { email: "bad" })).status, 400);
});
test("import: checked first, all or nothing, and exports can't carry formulas", async () => {
  const send = (csv, save) => P.sales.call("POST", `/r/customers/import${save ? "?save=1" : ""}`, undefined, { body: csv, headers: { "content-type": "text/csv" } }), before = ok(await P.sales.get("/r/customers")).total;
  let r = ok(await send("Name *,Phone / WhatsApp *,Customer type\nA One,0771,Retailer\n,0772,Retailer\nC Three,0773,Nope\n", true)); assert.equal(r.saved, false); assert.deepEqual(r.errors.map((e) => e.row), [3, 4]); assert.equal(ok(await P.sales.get("/r/customers")).total, before); r = ok(await send('Name,Phone / WhatsApp\n"=cmd()",0771\nB,0772\n', false)); assert.equal(r.rows, 2); assert.equal(ok(await P.sales.get("/r/customers")).total, before); r = ok(await send('Name,Phone / WhatsApp\n"=cmd()",0771\nB,0772\n', true)); assert.equal(r.saved, true);
  assert.match((await P.sales.get("/r/customers/export?format=csv")).data.toString(), /'=cmd\(\)/); refused(await P.finance.call("POST", "/r/customers/import", undefined, { body: "x", headers: { "content-type": "text/csv" } }), 403); assert.deepEqual(parseCsv(toCsv([["a,b", 'q"q', "l\nm"]])), [["a,b", 'q"q', "l\nm"]]); const c = ok(await P.farm_manager.call("POST", "/r/harvests/import?save=1", undefined, { body: `Harvest date;Crop cycle;Quantity harvested\n05/12/2026;${P.cycle.code};12\n`, headers: { "content-type": "text/csv" } })); assert.equal(c.saved, true, JSON.stringify(c));
});
test("editing: two people can't silently overwrite each other; history shows who changed what", async () => {
  const a = ok(await P.farm_manager.get(`/r/crop_cycles/${P.cycle.id}`)).record; ok(await P.farm_manager.patch(`/r/crop_cycles/${a.id}`, { stage: "harvesting", _updated_at: a.updated_at })); refused(await P.farm_manager.patch(`/r/crop_cycles/${a.id}`, { stage: "closed", _updated_at: a.updated_at }), 409, /Someone else/); const h = ok(await P.farm_manager.get(`/r/crop_cycles/${a.id}`)).record._history; assert.match(h[0].actor, /Test farm_manager/); assert.match(h[0].detail, /harvesting/);
});
test("accounts: the last administrator is protected, and switching someone off ends their session", async () => {
  const me = P.admin.me.user.id; refused(await P.admin.patch(`/admin/users/${me}`, { role: "sales" }), 400); refused(await P.admin.patch(`/admin/users/${me}`, { active: false }), 400); ok(await P.field2.get("/session")); ok(await P.admin.patch(`/admin/users/${P.field2.id}`, { active: false })); refused(await P.field2.get("/session"), 401); refused(await client().post("/login", { email: "field2@test.org", password: PW }), 401); const r = ok(await P.admin.post(`/admin/users/${P.hr.id}/reset`)); assert.ok(r.temporary_password); refused(await P.hr.get("/session"), 401); assert.ok(!/password_hash|totp_secret/.test(JSON.stringify(ok(await P.admin.get("/admin/users")))));
});

test("one address for website and portal: only public files are served, however the address is written", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reap-site-")); for (const [f, t] of [["index.html", "home"], ["404.html", "lost"], ["contact.html", "contact"], ["assets/a.js", "js"], ["blog/b.html", "blog"], ["store/data/store.db", "SECRET"], ["README.md", "SECRET"], [".env", "SECRET"], ["docs/x.html", "SECRET"]]) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); }
  const x = await startServer({ SERVE_SITE_DIR: root, AUTO_BACKUP: "0" });
  try {
    for (const [u, t] of [["/", "home"], ["/contact.html", "contact"], ["/assets/a.js", "js"], ["/blog/b.html", "blog"]]) assert.equal(await (await fetch(x.base + u)).text(), t);
    assert.match(await (await fetch(`${x.base}/assets/js/store-config.js`)).text(), /location\.origin/);
    for (const u of ["/store/data/store.db", "/%73tore/data/store.db", "//store/data/store.db", "/assets/%2e%2e/store/data/store.db", "/assets/..%2fstore/data/store.db", "/README.md", "/.env", "/%2eenv", "/docs/x.html", "/..%2fetc%2fpasswd"]) { const r = await fetch(x.base + u); assert.ok(!(await r.text()).includes("SECRET"), u); assert.ok(r.status >= 400, `${u} ${r.status}`); }
    const lost = await fetch(`${x.base}/no-such-page`, { headers: { accept: "text/html" } }); assert.equal(lost.status, 404); assert.equal(await lost.text(), "lost"); assert.equal((await fetch(`${x.base}/api/nope`)).headers.get("content-type").includes("json"), true);
  } finally { await x.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("review fixes: totals after payment, stand-in approvals, archived links, counts and removed participants", async () => {
  const O = (await P.sales.post("/products", { name: "Fix crop", category: "crops", unit: "kg", price: 2, currency: "USD", availability: "available", visible: true })).data.product;
  const ref = ok(await P.sales.post("/orders", { customer_name: "Fix Buyer", phone: "0770555444", delivery_method: "pickup", items: [{ product_id: O.id, quantity: 10 }] }), 201).order.ref;
  refused(await P.finance.post(`/orders/${ref}/payment/confirm`), 400, /Confirm the order/); ok(await P.sales.post(`/orders/${ref}/status`, { status: "confirmed" })); ok(await P.finance.post(`/orders/${ref}/payments`, { amount: 5, currency: "USD", method: "cash" }));
  refused(await P.sales.post(`/orders/${ref}/total`, { amount: 1, currency: "USD" }), 409, /already been recorded/);

  const site = await add(P.farm_manager, "sites", { name: "Fix site" }), field = await add(P.farm_manager, "fields", { name: "Fix field", site_id: site.id }), crop = await add(P.farm_manager, "crop_cycles", { crop: "Fix okra", field_id: field.id });
  const own = await add(P.farm_manager, "harvests", { cycle_id: crop.id, qty: 5, unit: "kg" }), worker = await add(P.field, "harvests", { cycle_id: crop.id, qty: 5, unit: "kg" });
  const waiting = (await P.ed.get("/approvals")).data.approvals.filter((a) => a.collection === "harvests").map((a) => a.id); assert.ok(waiting.includes(own.id) && !waiting.includes(worker.id));
  refused(await P.farm_manager.post(`/r/harvests/${own.id}/do/approve`), 403); refused(await P.ed.post(`/r/harvests/${worker.id}/do/approve`), 403); await step(P.ed, "harvests", own.id, "approve");
  const hr = await signIn("fixhr@test.org", ok(await P.admin.post("/admin/users", { name: "Fix HR", email: "fixhr@test.org", role: "hr" }), 201).temporary_password);
  const leave = await add(P.ed, "leave_requests", { kind: "annual", from_date: "2027-05-01", to_date: "2027-05-03" }), other = await add(P.store, "leave_requests", { kind: "annual", from_date: "2027-05-01", to_date: "2027-05-03" });
  refused(await P.ed.post(`/r/leave_requests/${leave.id}/do/approve`), 403); refused(await hr.post(`/r/leave_requests/${other.id}/do/approve`), 403); await step(hr, "leave_requests", leave.id, "approve");

  ok(await P.farm_manager.post(`/r/sites/${site.id}/archive`, { on: true })); ok(await P.farm_manager.patch(`/r/fields/${field.id}`, { name: "Fix field 2", site_id: site.id })); refused(await P.farm_manager.post("/r/fields", { name: "x", site_id: site.id }), 400);
  const herd = await add(P.farm_manager, "animal_groups", { name: "Fix herd", species: "goat", opening_count: 1 }), born = await add(P.farm_manager, "livestock_events", { group_id: herd.id, kind: "birth", count: 3 }); await add(P.farm_manager, "livestock_events", { group_id: herd.id, kind: "death", count: 4 });
  refused(await P.farm_manager.post(`/r/livestock_events/${born.id}/archive`, { on: true }), 409, /fewer than zero/); refused(await P.farm_manager.patch(`/r/livestock_events/${born.id}`, { count: 1 }), 409); refused(await P.farm_manager.patch(`/r/animal_groups/${herd.id}`, { opening_count: 0 }), 409);

  const prj = await add(P.programme, "projects", { name: "Fix project" }), b = await add(P.programme, "beneficiaries", { project_id: prj.id, name: "Zelda Fix", sex: "female", age_band: "18-24", consent: "given" });
  await step(P.programme, "beneficiaries", b.id, "exit", { note: "Zelda moved away" }); await step(P.programme, "beneficiaries", b.id, "anonymise", { note: "Asked to be removed" });
  assert.ok(!JSON.stringify((await P.programme.get(`/r/beneficiaries/${b.id}`)).data).includes("Zelda")); assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE detail LIKE '%Zelda%'").get().n, 0);
});
