import { UserError, notFound } from "../errors.js";
import { tx, audit } from "../db.js";
import { UPLOAD_PATH_RE, uploadExists } from "../images.js";
import { COLLECTIONS, MODULES } from "./collections.js";
import { nextCode, notify, portalSettings } from "./db.js";
import { balance, postMove, syncProduct, SIGNED } from "./stock.js";
import { checkTransaction, insertTransaction, budgetUsed } from "./money.js";
import { deleteAttachments } from "./files.js";

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const qid = (s) => `"${s}"`;
const r2 = (n) => Math.round(n * 100) / 100;
export const actorName = (u) => `${u.name} (#${u.id})`;

/* ------------------------------ access ------------------------------ */
export function collection(id) { const c = Object.hasOwn(COLLECTIONS, id) ? COLLECTIONS[id] : null; if (!c) throw notFound("Not found."); return c; }
const letters = (u, c) => c.acc[u.role] || "";
export const canRead = (u, c) => /[rop]/.test(letters(u, c));
export const can = (u, c, letter) => letters(u, c).includes(letter);
const deny = () => new UserError("Your role doesn't include that.", 403, "forbidden");
const need = (u, c, letter) => { if (letter === "r" ? !canRead(u, c) : !can(u, c, letter)) throw deny(); };

/** SQL that limits rows to what this person may see. Every read goes through it. */
export function scope(u, c) {
  const l = letters(u, c);
  if (l.includes("r")) return { sql: "1", args: [] };
  if (l.includes("o")) return { sql: `(${c.ownCols.map((k) => `t.${qid(k)} = ?`).join(" OR ")})`, args: c.ownCols.map(() => u.id) };
  if (l.includes("p")) return { sql: `(${c.projectSql} IN (SELECT id FROM p_projects WHERE officer = ? OR me_officer = ?))`, args: [u.id, u.id] };
  return { sql: "0", args: [] };
}
function fetchRow(db, u, c, id) {
  const s = scope(u, c);
  const r = db.prepare(`SELECT t.* FROM ${c.table} t WHERE t.id = ? AND ${s.sql}`).get(Number(id) || 0, ...s.args);
  if (!r) throw notFound(`${c.one} not found.`);
  return r;
}
const isOwn = (u, c, r) => (c.ownCols || ["created_by"]).some((k) => r[k] === u.id);

/* ------------------------------ validation ------------------------------ */
function cleanValue(db, cfg, u, f, v) {
  const empty = v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
  if (empty) { if (f.required) throw new UserError(`${f.label} is required.`); return null; }
  const bad = (m) => { throw new UserError(`${f.label}: ${m}`); };
  switch (f.type) {
    case "text": case "long": {
      if (typeof v !== "string") bad("must be text.");
      v = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim(); const max = f.max || (f.type === "text" ? 160 : 4000);
      if (!v && f.required) throw new UserError(`${f.label} is required.`);
      if (v.length > max) bad(`must be ${max} characters or fewer.`);
      if (f.name === "email" && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) bad("doesn't look like an email address.");
      return v;
    }
    case "int": case "num": {
      const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
      if (!Number.isFinite(n) || (f.type === "int" && !Number.isInteger(n))) bad(f.type === "int" ? "must be a whole number." : "must be a number.");
      if (n < 0 && f.name !== "temperature") bad("can't be below zero."); if (f.positive && n <= 0) bad("must be more than zero.");
      if (n > (f.max || 1e9)) bad("is too large.");
      return f.money ? r2(n) : Math.round(n * 1000) / 1000;
    }
    case "date": {
      const d = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) bad("must be a date like 2027-03-15.");
      if (d < "1950-01-01" || d > "2100-01-01") bad("is out of range."); return d;
    }
    case "bool": return v === true || v === 1 || v === "1" || v === "true" || v === "yes" ? 1 : 0;
    case "select": { const o = f.options.find((x) => x[0] === v); if (!o || o[2]?.system) bad("choose one from the list."); return v; }
    case "user": { const x = db.prepare("SELECT id FROM users WHERE id = ? AND active = 1").get(Number(v)); if (!x) bad("person not found."); return x.id; }
    case "ref": {
      const c = COLLECTIONS[f.to], s = canRead(u, c) ? scope(u, c) : { sql: "1", args: [] };
      const x = db.prepare(`SELECT t.id FROM ${c.table} t WHERE t.id = ? AND t.archived_at IS NULL AND ${s.sql}`).get(Number(v) || 0, ...s.args); if (!x) bad("not found."); return x.id;
    }
    case "product": { const x = db.prepare("SELECT id FROM products WHERE id = ? AND archived_at IS NULL").get(Number(v)); if (!x) bad("not found."); return x.id; }
    case "order": { const x = db.prepare("SELECT ref FROM orders WHERE ref = ?").get(String(v).trim().toUpperCase()); if (!x) bad("order not found."); return x.ref; }
    case "image": if (!UPLOAD_PATH_RE.test(v) || !uploadExists(cfg.dataDir, v)) bad("photo not found. Upload it again."); return v;
    case "lines": return JSON.stringify(cleanLines(db, f, v));
    default: throw new Error(`unknown field type ${f.type}`);
  }
}
function cleanLines(db, f, v) {
  if (!Array.isArray(v) || v.length > 60) throw new UserError(`${f.label}: add between 1 and 60 lines.`);
  return v.map((l, i) => {
    const at = `Line ${i + 1}`, qty = Number(l.qty);
    if (f.receive) {
      if (!Number.isFinite(qty) || qty < 0 || qty > 1e9) throw new UserError(`${at}: enter the quantity that arrived.`);
      return { line: Number(l.line), qty, batch: String(l.batch || "").slice(0, 60), expiry: /^\d{4}-\d{2}-\d{2}$/.test(l.expiry || "") ? l.expiry : null };
    }
    const item = l.item_id ? db.prepare("SELECT id, name, unit FROM p_items WHERE id = ? AND archived_at IS NULL").get(Number(l.item_id)) : null;
    if (l.item_id && !item) throw new UserError(`${at}: stock item not found.`);
    const what = item ? item.name : String(l.what || "").trim().slice(0, 160); if (!what) throw new UserError(`${at}: say what to buy.`);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1e9) throw new UserError(`${at}: enter a quantity.`);
    const cost = l.unit_cost === "" || l.unit_cost === null || l.unit_cost === undefined ? 0 : Number(l.unit_cost); if (!Number.isFinite(cost) || cost < 0 || cost > 1e9) throw new UserError(`${at}: the unit price is not a number.`);
    return { item_id: item?.id || null, what, qty, unit: item ? item.unit : String(l.unit || "each").slice(0, 30), unit_cost: r2(cost), received: 0 };
  });
}
const lineTotal = (json) => r2((JSON.parse(json || "[]")).reduce((n, l) => n + l.qty * l.unit_cost, 0));
export function cleanInput(db, cfg, u, fields, input, partial = false) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new UserError("Nothing was sent.");
  const out = {};
  for (const f of fields) {
    if (f.system) continue;
    if (input[f.name] === undefined) { if (partial) continue; if (f.default !== undefined) { out[f.name] = f.default === "today" ? today() : f.default === "me" ? u.id : f.default; continue; } }
    out[f.name] = cleanValue(db, cfg, u, f, input[f.name]);
  }
  return out;
}

/* ------------------------------ rules for particular records ------------------------------ */
const COUNT_IN = ["birth", "purchase", "transfer_in"], COUNT_OUT = ["death", "sale", "transfer_out"], FISH_OUT = ["mortality", "harvest", "sale", "transfer", "loss"];
const animalsNow = (db, id, skip = 0) => db.prepare(`SELECT g.opening_count + COALESCE((SELECT SUM(CASE WHEN kind IN ('birth','purchase','transfer_in') THEN count WHEN kind IN ('death','sale','transfer_out') THEN -count ELSE 0 END) FROM p_livestock_events e WHERE e.group_id = g.id AND e.archived_at IS NULL AND e.id != ?), 0) AS n FROM p_animal_groups g WHERE g.id = ?`).get(skip, id).n;
const fishNow = (db, id, skip = 0) => db.prepare(`SELECT b.stocked - COALESCE((SELECT SUM(count) FROM p_fish_events e WHERE e.batch_id = b.id AND e.archived_at IS NULL AND e.kind IN ('mortality','harvest','sale','transfer','loss') AND e.id != ?), 0) AS n FROM p_fish_batches b WHERE b.id = ?`).get(skip, id).n;
/** After any change, the animals or fish left can't be fewer than none. */
function checkHeads(db, id, r) {
  const g = id === "livestock_events" ? r.group_id : id === "animal_groups" ? r.id : null, b = id === "fish_events" ? r.batch_id : id === "fish_batches" ? r.id : null;
  if ((g && animalsNow(db, g) < 0) || (b && fishNow(db, b) < 0)) throw new UserError("This change would leave fewer than zero animals, because later deaths, sales or transfers depend on it. Correct those records first.", 409, "count");
}
const isMinor = (band) => ["0-5", "6-12", "13-17"].includes(band);
const order = (a, b, m) => { if (a && b && b < a) throw new UserError(m); };

/** v = the full record as it will be after saving; prev = the record before (on edits). May change v; may return { status }. */
const CHECK = {
  crop_cycles: ({ v }) => order(v.planting_date, v.expected_harvest, "The harvest can't be before planting."),
  harvests: ({ db, v }) => { if (v.date > today()) throw new UserError("The harvest date is in the future."); if (v.item_id) { const it = db.prepare("SELECT * FROM p_items WHERE id = ?").get(v.item_id); if (it.unit.toLowerCase() !== v.unit.toLowerCase()) throw new UserError(`${it.name} is stocked in ${it.unit}. Record this harvest in ${it.unit}, or leave the stock item empty.`); } },
  livestock_events: ({ db, v, prev }) => {
    const counted = [...COUNT_IN, ...COUNT_OUT].includes(v.kind); if (counted && !v.count) throw new UserError("Enter the number of animals.");
    if (["weight", "eggs", "milk", "feed"].includes(v.kind) && !v.qty) throw new UserError("Enter the quantity.");
    if (COUNT_OUT.includes(v.kind)) { const n = animalsNow(db, v.group_id, prev?.id); if (v.count > n) throw new UserError(`There are only ${n} animals in this record.`); }
  },
  fish_events: ({ db, v, prev }) => { if (FISH_OUT.includes(v.kind)) { if (!v.count) throw new UserError("Enter the number of fish."); const n = fishNow(db, v.batch_id, prev?.id); if (v.count > n) throw new UserError(`There are only ${n} fish left in this batch.`); } if (v.kind === "feed" && !v.qty) throw new UserError("Enter the feed quantity in kg."); if (v.kind === "water_quality" && [v.temperature, v.ph, v.oxygen].every((x) => x === null || x === undefined)) throw new UserError("Enter at least one water reading."); },
  items: ({ db, v, prev }) => {
    if (v.product_id && db.prepare("SELECT 1 FROM p_items WHERE product_id = ? AND archived_at IS NULL AND id != ?").get(v.product_id, prev?.id || 0)) throw new UserError("That product is already linked to another stock item.");
    if (prev && prev.unit !== v.unit && db.prepare("SELECT 1 FROM p_stock_moves WHERE item_id = ? LIMIT 1").get(prev.id)) throw new UserError("The unit can't change once stock has been recorded. Create a new item instead.");
  },
  stock_moves: ({ v }) => { if (v.date > today()) throw new UserError("The date is in the future."); if (v.kind === "issue" && !v.purpose) throw new UserError("Choose what the stock was issued for."); if (["adjust_up", "adjust_down", "damage"].includes(v.kind) && !v.notes) throw new UserError("Add a note that explains this correction."); if (v.kind === "receive") order(v.date, v.expiry, "This stock is already past its expiry date."); },
  purchase_requests: ({ db, v }) => needNgo(db, v),
  bills: ({ db, v }) => needNgo(db, v), budgets: ({ db, v }) => { needNgo(db, v); if (v.year < 2020 || v.year > 2100) throw new UserError("Enter a year like 2027."); },
  projects: ({ u, v, prev }) => { order(v.start_date, v.end_date, "The project can't end before it starts."); if (!prev && u.role === "programme" && v.officer !== u.id) throw new UserError("New projects start with you as responsible officer. You can hand the project over afterwards."); },
  beneficiaries: ({ v }) => { if (v.consent === "refused") throw new UserError("This person refused consent, so their details can't be kept. Count them in the activity totals instead."); if (v.consent === "given" && !v.consent_date) v.consent_date = today(); if (isMinor(v.age_band) && !v.guardian) throw new UserError("Add a parent or guardian for anyone under 18."); if (v.photo_consent && v.consent !== "given") throw new UserError("Photo permission needs consent to be given first."); },
  attendance: ({ db, v }) => { if (!sameProject(db, "p_activities", v.activity_id, "p_beneficiaries", v.beneficiary_id)) throw new UserError("That participant belongs to a different project."); },
  distributions: ({ db, v }) => { if (v.beneficiary_id && db.prepare("SELECT project_id FROM p_beneficiaries WHERE id = ?").get(v.beneficiary_id).project_id !== v.project_id) throw new UserError("That participant belongs to a different project."); },
  transactions: ({ db, v }) => { if (v.date > today()) throw new UserError("The date is in the future."); return { status: checkTransaction(db, v, portalSettings(db)) }; },
  leave_requests: ({ v }) => order(v.from_date, v.to_date, "The last day can't be before the first day."),
  posts: ({ v }) => { if (v.kind === "event" && !v.event_date) throw new UserError("Add the event date."); },
};
function needNgo(db, v) { if (v.project_id && db.prepare("SELECT fund FROM p_cost_centres WHERE id = ?").get(v.cost_centre_id).fund !== "ngo") throw new UserError("Project money must use an NGO cost centre, so donor and commercial funds stay separate."); }
const sameProject = (db, t1, a, t2, b) => db.prepare(`SELECT (SELECT project_id FROM ${t1} WHERE id = ?) = (SELECT project_id FROM ${t2} WHERE id = ?) AS ok`).get(a, b).ok === 1;

/** What happens when an approval step is taken. Runs inside the same transaction as the step. */
const ON_ACTION = {
  "harvests.approve": ({ db, u, r }) => { if (r.item_id) postMove(db, { item_id: r.item_id, kind: "receive", qty: r.qty, date: r.date, cycle_id: r.cycle_id, batch: r.code, notes: `Harvest ${r.code}` }, u.id); },
  "stock_moves.reverse": ({ db, u, r, note }) => {
    if (["sale", "sale_return"].includes(r.kind)) throw new UserError("This came from an order. Change the order instead.");
    const n = balance(db, r.item_id) + (["receive", "return", "adjust_up"].includes(r.kind) ? -r.qty : r.qty);
    if (n < 0) throw new UserError("Some of this stock has already been used, so it can't be reversed.", 409, "stock");
    const t = now(), { id: _i, client_id: _c, ...copy } = r, v = { ...copy, code: nextCode(db, "STK"), date: today(), qty: -r.qty, status: "reversal", notes: `Reversal of ${r.code}: ${note}`, created_by: u.id, updated_by: u.id, created_at: t, updated_at: t }, k = Object.keys(v);
    db.prepare(`INSERT INTO p_stock_moves (${k.map(qid).join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((x) => v[x]));
    syncProduct(db, db.prepare("SELECT * FROM p_items WHERE id = ?").get(r.item_id));
  },
  "transactions.reverse": ({ db, u, r, note }) => {
    if (r.order_ref) throw new UserError("This came from an order. Change the order's payment instead.");
    const keep = ["kind", "currency", "account_id", "cost_centre_id", "to_cost_centre_id", "project_id", "party", "method", "reference"];
    insertTransaction(db, { ...Object.fromEntries(keep.map((k) => [k, r[k]])), date: today(), amount: -r.amount, status: "reversal", description: `Reversal of ${r.code}`, notes: note }, u.id);
    if (r.bill_id) db.prepare("UPDATE p_bills SET status = 'open' WHERE id = ?").run(r.bill_id);
  },
  "transactions.approve": ({ db, r }) => { if (r.bill_id) db.prepare("UPDATE p_bills SET status = 'paid' WHERE id = ?").run(r.bill_id); },
  "transactions.reject": ({ db, r }) => { if (r.bill_id) db.prepare("UPDATE p_bills SET status = 'open' WHERE id = ?").run(r.bill_id); },
  "bills.pay": ({ db, u, r, input }) => {
    const v = { date: input.date, kind: r.direction === "payable" ? "expense" : "income", description: `${r.code}: ${r.description}`, amount: r.amount, currency: r.currency, account_id: input.account_id, cost_centre_id: r.cost_centre_id, project_id: r.project_id, party: r.party, method: input.method, reference: input.reference, bill_id: r.id };
    if (v.date > today()) throw new UserError("The date is in the future.");
    const status = checkTransaction(db, v, portalSettings(db)); insertTransaction(db, { ...v, status }, u.id);
    if (status === "pending") { notify(db, { roles: ["ed"], text: `Payment awaiting approval: ${r.party}, ${r.currency} ${r.amount}`, link: "approvals" }); return { status: "awaiting" }; }
  },
  "purchase_requests.order": ({ db, u, r, input }) => { const t = now(); db.prepare("INSERT INTO p_purchase_orders (code, status, supplier_id, request_id, expected, currency, lines, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(nextCode(db, "PO"), "open", input.supplier_id, r.id, input.expected, r.currency, r.lines, u.id, u.id, t, t); },
  "purchase_orders.receive": ({ db, u, r, input }) => {
    const ls = JSON.parse(r.lines), seen = new Set(); let any = false;
    if (input.date > today()) throw new UserError("The date is in the future.");
    for (const g of JSON.parse(input.received)) {
      const l = ls[g.line]; if (!l || seen.has(g.line)) throw new UserError("One of the lines was not found."); seen.add(g.line); if (!g.qty) continue;
      if (l.received + g.qty > l.qty + 1e-9) throw new UserError(`${l.what}: only ${r2(l.qty - l.received)} ${l.unit} still to come.`);
      l.received = r2(l.received + g.qty); any = true;
      if (l.item_id) postMove(db, { item_id: l.item_id, kind: "receive", qty: g.qty, date: input.date, unit_cost: l.unit_cost, currency: r.currency, supplier_id: r.supplier_id, batch: g.batch, expiry: g.expiry, location: input.location, notes: `${r.code}${input.delivery_note ? `, delivery note ${input.delivery_note}` : ""}` }, u.id);
    }
    if (!any) throw new UserError("Enter at least one quantity that arrived.");
    db.prepare("UPDATE p_purchase_orders SET lines = ? WHERE id = ?").run(JSON.stringify(ls), r.id);
    const done = ls.every((l) => l.received >= l.qty - 1e-9); notify(db, { roles: ["finance"], text: `${r.code}: goods ${done ? "received" : "partly received"}. A supplier bill may be due.`, link: `purchase_orders/${r.id}` });
    return { status: done ? "received" : "part_received" };
  },
  "beneficiaries.anonymise": ({ db, cfg, r }) => { db.prepare("UPDATE p_beneficiaries SET name = 'Removed', phone = NULL, guardian = NULL, notes = NULL, community = NULL, photo_consent = 0 WHERE id = ?").run(r.id); db.prepare("UPDATE audit_log SET detail = '' WHERE entity = 'beneficiaries' AND entity_id = ?").run(String(r.id)); deleteAttachments(db, cfg, "beneficiaries", r.id); },
  "posts.publish": ({ db, r }) => { if (r.shows_people && !r.consent_ok) throw new UserError("This names or shows people. Confirm that everyone gave permission before publishing."); db.prepare("UPDATE p_posts SET published_at = ? WHERE id = ?").run(now(), r.id); },
};
/** Notes, and any reason typed in, stay private to people who can open the record. */

/* ------------------------------ output ------------------------------ */
const COMPUTE = {
  animal_groups: (db, r) => ({ current_count: animalsNow(db, r.id) }),
  fish_batches: (db, r) => ({ current_count: fishNow(db, r.id) }),
  items: (db, r) => { const b = balance(db, r.id); return { balance: b, stock_state: b <= 0 ? "Out" : r.min_level !== null && b < r.min_level ? "Low" : "OK" }; },
  purchase_requests: (db, r) => ({ total: lineTotal(r.lines) }), purchase_orders: (db, r) => ({ total: lineTotal(r.lines) }),
  customers: (db, r) => ({ orders_count: db.prepare("SELECT COUNT(*) AS n FROM orders WHERE phone_norm = ?").get(String(r.phone || "").replace(/\D/g, "")).n }),
  activities: (db, r) => { const n = db.prepare("SELECT COUNT(*) AS n FROM p_attendance WHERE activity_id = ? AND present = 1 AND archived_at IS NULL").get(r.id).n; return { total_reached: Math.max(n, (r.female || 0) + (r.male || 0)) }; },
  indicators: (db, r) => { const x = db.prepare("SELECT value FROM p_indicator_readings WHERE indicator_id = ? AND archived_at IS NULL ORDER BY date DESC, id DESC LIMIT 1").get(r.id); const span = r.target - (r.baseline || 0); return { latest: x ? x.value : null, progress: x && span ? `${Math.max(0, Math.round(((x.value - (r.baseline || 0)) / span) * 100))}%` : "–" }; },
  budgets: (db, r) => { const u = budgetUsed(db, r); return { used: u, used_pct: Math.round((u / r.amount) * 100) }; },
  leave_requests: (db, r) => ({ days: Math.round((Date.parse(r.to_date) - Date.parse(r.from_date)) / 86400_000) + 1 }),
};
const optLabel = (f, v) => f.options.find((o) => o[0] === v)?.[1] ?? v;
/** The short name shown wherever a record is referred to. Participants are only ever shown by code. */
export function labelOf(db, c, r) {
  if (!r) return "";
  const f = c.byName[c.title]; let t = c.title === "code" ? r.code : r[c.title];
  if (f?.type === "select") t = optLabel(f, t); if (f?.type === "ref") t = refLabel(db, f.to, t);
  if (c.id === "crop_cycles") { const fl = db.prepare("SELECT name FROM p_fields WHERE id = ?").get(r.field_id); return `${t}${r.variety ? ` (${r.variety})` : ""} · ${fl?.name || ""}`; }
  if (c.id === "fish_batches") return `${t} · ${r.code}`;
  return String(t || r.code || `#${r.id}`);
}
function refLabel(db, to, id) { const c = COLLECTIONS[to]; return id ? labelOf(db, c, db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(id)) : ""; }
export const userName = (db, id) => (id ? db.prepare("SELECT name FROM users WHERE id = ?").get(id)?.name || "Former user" : "System");

function shape(db, u, c, r, { full = false } = {}) {
  const out = { id: r.id, code: r.code, status: r.status, created_at: r.created_at, updated_at: r.updated_at, created_by: r.created_by, archived: !!r.archived_at, note: r.note, _labels: { created_by: userName(db, r.created_by) }, _title: labelOf(db, c, r) };
  for (const f of c.fields) {
    if (f.private && !full) { out[f.name] = null; continue; }
    const v = r[f.name]; out[f.name] = f.type === "lines" ? JSON.parse(v || "[]") : f.type === "bool" ? !!v : v;
    if (v === null || v === undefined) continue;
    if (f.type === "ref") out._labels[f.name] = refLabel(db, f.to, v); else if (f.type === "user") out._labels[f.name] = userName(db, v); else if (f.type === "product") out._labels[f.name] = db.prepare("SELECT name FROM products WHERE id = ?").get(v)?.name || "";
  }
  if (COMPUTE[c.id]) Object.assign(out, COMPUTE[c.id](db, r));
  out._can = { edit: canEdit(u, c, r), archive: can(u, c, "a") && !c.posted, actions: allowedActions(db, u, c, r) };
  return out;
}
const canEdit = (u, c, r) => can(u, c, "u") && !c.posted && !r.archived_at && !(c.lock || []).includes(r.status);
/** Someone may decide if their role does, or, as a stand-in, when the person who normally decides entered the record themselves. */
const decides = (db, u, a, r) => (a.roles || []).includes(u.role) || (!!a.backup?.includes(u.role) && a.roles.includes(db.prepare("SELECT role FROM users WHERE id = ?").get(r.created_by)?.role));
function allowedActions(db, u, c, r) {
  if (r.archived_at || !canRead(u, c)) return [];
  return Object.entries(c.actions || {}).filter(([, a]) => a.from.includes(r.status) && (decides(db, u, a, r) || (a.own && isOwn(u, c, r))) && !(a.notSelf && r.created_by === u.id)).map(([k]) => k);
}

/* ------------------------------ reading ------------------------------ */
export function list(db, u, id, { q = "", status = "", archived = false, sort = "", dir = "", limit = 50, offset = 0, from = "", to = "", ref: refs = {} } = {}) {
  const c = collection(id); need(u, c, "r");
  const s = scope(u, c), w = [s.sql, archived ? "t.archived_at IS NOT NULL" : "t.archived_at IS NULL"], a = [...s.args];
  const stCol = c.statusField ? qid(c.statusField) : "status"; if (status) { w.push(`t.${stCol} = ?`); a.push(String(status)); }
  for (const [k, v] of Object.entries(refs)) { const f = c.byName[k]; if (f && ["ref", "user", "select", "order", "bool"].includes(f.type)) { w.push(`t.${qid(k)} = ?`); a.push(String(v)); } }
  const dateCol = c.byName.date ? "date" : null; if (dateCol && from) { w.push("t.date >= ?"); a.push(from); } if (dateCol && to) { w.push("t.date <= ?"); a.push(to); }
  if (q) {
    const like = `%${String(q).slice(0, 60).replace(/[%_\\]/g, "\\$&")}%`, parts = ["t.code LIKE ? ESCAPE '\\'"]; a.push(like);
    for (const f of c.fields) { if (["text", "order", "select"].includes(f.type)) { parts.push(`t.${qid(f.name)} LIKE ? ESCAPE '\\'`); a.push(like); } else if (f.type === "ref") { const rc = COLLECTIONS[f.to], tf = rc.byName[rc.title]; if (tf && !tf.private && tf.type === "text") { parts.push(`t.${qid(f.name)} IN (SELECT id FROM ${rc.table} WHERE ${qid(rc.title)} LIKE ? ESCAPE '\\')`); a.push(like); } } }
    w.push(`(${parts.join(" OR ")})`);
  }
  const key = c.byName[sort] && !c.byName[sort].private ? sort : ["code", "created_at", "updated_at", "status"].includes(sort) ? sort : c.sort || "id";
  const d = dir === "asc" ? "ASC" : dir === "desc" ? "DESC" : c.sortAsc ? "ASC" : "DESC", where = w.join(" AND ");
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${c.table} t WHERE ${where}`).get(...a).n;
  const rows = db.prepare(`SELECT t.* FROM ${c.table} t WHERE ${where} ORDER BY t.${qid(key)} ${d}, t.id ${d} LIMIT ? OFFSET ?`).all(...a, Math.min(Number(limit) || 50, 5000), Math.max(Number(offset) || 0, 0));
  return { total, rows: rows.map((r) => shape(db, u, c, r)) };
}
export function get(db, u, id, rid) {
  const c = collection(id); need(u, c, "r"); const r = fetchRow(db, u, c, rid), out = shape(db, u, c, r, { full: true });
  if (c.private) audit(db, actorName(u), "view_personal_details", id, r.id, "");
  out._history = db.prepare("SELECT at, actor, action, detail FROM audit_log WHERE entity = ? AND entity_id = ? AND action != 'view_personal_details' ORDER BY id DESC LIMIT 40").all(id, String(r.id));
  out._related = Object.values(COLLECTIONS).flatMap((k) => (canRead(u, k) && !k.hidden ? k.fields.filter((f) => f.type === "ref" && f.to === id && !f.system).slice(0, 1).map((f) => { const s = scope(u, k); return { collection: k.id, field: f.name, label: k.label, count: db.prepare(`SELECT COUNT(*) AS n FROM ${k.table} t WHERE t.${qid(f.name)} = ? AND t.archived_at IS NULL AND ${s.sql}`).get(r.id, ...s.args).n, add: can(u, k, "c") && !k.noCreate }; }) : []));
  return out;
}
/** Names for drop-down lists. Allowed if the person can read the records, or needs them to fill in one of their own forms. */
export function options(db, u, id, q = "") {
  if (id === "users") return db.prepare("SELECT id, name AS label, role FROM users WHERE active = 1 ORDER BY name").all();
  if (id === "products") { if (!Object.values(COLLECTIONS).some((k) => can(u, k, "c") && k.fields.some((f) => f.type === "product"))) throw deny(); return db.prepare("SELECT id, name AS label FROM products WHERE archived_at IS NULL ORDER BY name").all(); }
  const c = collection(id), reads = canRead(u, c);
  if (!reads && !Object.values(COLLECTIONS).some((k) => (can(u, k, "c") || can(u, k, "u")) && k.fields.some((f) => (f.type === "ref" && f.to === id) || (f.type === "lines" && id === "items")))) throw deny();
  if (!reads && c.private) throw deny();
  const s = reads ? scope(u, c) : { sql: "1", args: [] };
  return db.prepare(`SELECT t.* FROM ${c.table} t WHERE t.archived_at IS NULL AND ${s.sql} ORDER BY t.id DESC LIMIT 1000`).all(...s.args)
    .map((r) => ({ id: r.id, label: labelOf(db, c, r), ...(c.id === "items" ? { unit: r.unit } : {}), ...(c.id === "accounts" ? { kind: r.kind } : {}) })).filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase())).sort((x, y) => x.label.localeCompare(y.label));
}

/* ------------------------------ writing ------------------------------ */
const APPROVE_KEYS = ["approve", "publish"], WAITING = ["submitted", "pending"];
function tellApprovers(db, u, c, r) {
  if (!WAITING.includes(r.status)) return;
  const roles = new Set(APPROVE_KEYS.flatMap((k) => { const a = c.actions?.[k]; return [...(a?.roles || []), ...(a?.backup && a.roles.includes(u.role) ? a.backup : [])]; }));
  if (roles.size) notify(db, { roles: [...roles], except: u.id, text: `${c.one} awaiting your decision: ${labelOf(db, c, r)}`, link: `${c.id}/${r.id}` });
}
function unique(e, c) { if (/UNIQUE constraint failed/.test(e.message)) return new UserError(`That ${c.one.toLowerCase()} is already recorded.`, 409, "duplicate"); return e; }

export function create(db, cfg, u, id, input, { inTx = false } = {}) {
  const c = collection(id); need(u, c, "c"); if (c.noCreate) throw deny();
  const clientId = typeof input?._client_id === "string" && /^[\w-]{8,64}$/.test(input._client_id) ? `${u.id}:${input._client_id}` : null;
  const run = () => {
    if (clientId) { const had = db.prepare(`SELECT id FROM ${c.table} WHERE client_id = ?`).get(clientId); if (had) return had.id; } // sent twice from a weak connection
    const v = cleanInput(db, cfg, u, c.fields, input), extra = CHECK[id]?.({ db, u, v }) || {}, t = now();
    let rid;
    if (id === "stock_moves") rid = postMove(db, { ...v, client_id: clientId }, u.id);
    else {
      const row = { ...v, code: c.code ? nextCode(db, c.code) : null, client_id: clientId, status: extra.status || c.initial || "", created_by: u.id, updated_by: u.id, created_at: t, updated_at: t }, k = Object.keys(row);
      try { rid = Number(db.prepare(`INSERT INTO ${c.table} (${k.map(qid).join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((x) => row[x])).lastInsertRowid); } catch (e) { throw unique(e, c); }
    }
    const r = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(rid);
    if (id === "items") syncProduct(db, r);
    if (id === "tasks" && r.assignee) notify(db, { users: [r.assignee], except: u.id, text: `New task: ${r.title}, due ${r.due}`, link: `tasks/${r.id}` });
    tellApprovers(db, u, c, r); audit(db, actorName(u), "create", id, rid, "");
    return rid;
  };
  const rid = inTx ? run() : tx(db, run);
  return shape(db, u, c, db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(rid));
}
export function update(db, cfg, u, id, rid, input) {
  const c = collection(id); need(u, c, "u");
  tx(db, () => {
    const r = fetchRow(db, u, c, rid);
    if (!canEdit(u, c, r)) throw new UserError("This record is locked and can't be edited now.", 409, "locked");
    if (input?._updated_at && input._updated_at !== r.updated_at) throw new UserError("Someone else changed this record while you were editing. Close it, open it again and redo your change.", 409, "conflict");
    // A link that isn't being changed stays valid even if what it points to was archived since.
    const same = (f) => ["ref", "user", "product"].includes(f.type) && r[f.name] !== null && String(input?.[f.name]) === String(r[f.name]);
    const v = cleanInput(db, cfg, u, c.fields.filter((f) => !same(f)), input, true);
    for (const f of c.fields) if (f.fixed && v[f.name] !== undefined && v[f.name] !== r[f.name]) throw new UserError(`${f.label} can't be changed after saving.`);
    const full = Object.fromEntries(c.fields.map((f) => [f.name, v[f.name] === undefined ? r[f.name] : v[f.name]]));
    CHECK[id]?.({ db, u, v: full, prev: r });
    const changed = c.fields.filter((f) => !f.system && full[f.name] !== r[f.name]); if (!changed.length) return;
    try { db.prepare(`UPDATE ${c.table} SET ${changed.map((f) => `${qid(f.name)} = ?`).join(", ")}, updated_by = ?, updated_at = ? WHERE id = ?`).run(...changed.map((f) => full[f.name]), u.id, now(), r.id); } catch (e) { throw unique(e, c); }
    checkHeads(db, id, r); checkHeads(db, id, full);
    if (id === "items") syncProduct(db, { ...r, ...full });
    if (id === "tasks" && full.assignee && full.assignee !== r.assignee) notify(db, { users: [full.assignee], except: u.id, text: `New task: ${full.title}, due ${full.due}`, link: `tasks/${r.id}` });
    audit(db, actorName(u), "update", id, r.id, Object.fromEntries(changed.map((f) => [f.label, f.private || f.type === "long" || f.type === "lines" ? "changed" : [r[f.name], full[f.name]]])));
  });
  const x = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(Number(rid)); return shape(db, u, c, x);
}
export function setArchived(db, u, id, rid, on) {
  const c = collection(id); need(u, c, "a"); if (c.posted) throw deny();
  return tx(db, () => {
    const r = fetchRow(db, u, c, rid); if (!!r.archived_at === on) return { ok: true };
    if (on && id === "items" && balance(db, r.id) !== 0) throw new UserError("This item still has stock. Issue or correct it to zero first.");
    if (on && r.status === "approved" && r.item_id && id === "harvests") throw new UserError("This harvest is already in stock. Reverse the stock movement instead.");
    try { db.prepare(`UPDATE ${c.table} SET archived_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`).run(on ? now() : null, u.id, now(), r.id); } catch (e) { throw unique(e, c); }
    checkHeads(db, id, r); audit(db, actorName(u), on ? "archive" : "restore", id, r.id, ""); return { ok: true };
  });
}
export function act(db, cfg, u, id, rid, name, body = {}) {
  const c = collection(id); need(u, c, "r"); const a = Object.hasOwn(c.actions || {}, name) ? c.actions[name] : null; if (!a) throw notFound("That step was not found.");
  tx(db, () => {
    const r = fetchRow(db, u, c, rid);
    if (!allowedActions(db, u, c, r).includes(name)) {
      if (a.notSelf && r.created_by === u.id && a.from.includes(r.status)) throw new UserError("You entered this record, so someone else has to approve it.", 403, "self_approval");
      if (!a.from.includes(r.status)) throw new UserError("This record has already moved on. Refresh to see its current state.", 409, "conflict"); throw deny();
    }
    const note = String(body.note || "").trim().slice(0, 500); if (a.note === true && !note) throw new UserError("Please add a reason.");
    const input = a.input ? cleanInput(db, cfg, u, a.input, body) : {};
    const res = ON_ACTION[`${id}.${name}`]?.({ db, cfg, u, r, note, input }) || {}, to = res.status || a.to;
    db.prepare(`UPDATE ${c.table} SET status = ?, note = ?, updated_by = ?, updated_at = ? WHERE id = ?`).run(to, note || r.note, u.id, now(), r.id);
    audit(db, actorName(u), name, id, r.id, note ? { note } : ""); const after = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(r.id);
    tellApprovers(db, u, c, after);
    if (id === "tasks" && name === "finish") notify(db, { users: [r.created_by], except: u.id, text: `Task done, please check: ${r.title}`, link: `tasks/${r.id}` });
    else { const label = (c.statuses || []).find((s) => s[0] === to)?.[1] || to; notify(db, { users: [r.created_by, r.assignee], except: u.id, text: `${c.one} ${labelOf(db, c, r)}: ${label}`, link: `${id}/${r.id}` }); }
  });
  const x = db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(Number(rid)); return shape(db, u, c, x);
}
/** Everything waiting for this person's decision. */
export function approvals(db, u) {
  const out = [];
  for (const c of Object.values(COLLECTIONS)) for (const k of APPROVE_KEYS) {
    const a = c.actions?.[k]; if (!(a?.roles?.includes(u.role) || a?.backup?.includes(u.role)) || !canRead(u, c)) continue; const from = a.from.filter((s) => WAITING.includes(s) || s === "done"); if (!from.length) continue;
    const s = scope(u, c);
    for (const r of db.prepare(`SELECT t.* FROM ${c.table} t WHERE t.archived_at IS NULL AND t.status IN (${from.map(() => "?").join(",")}) AND ${s.sql} ORDER BY t.id LIMIT 200`).all(...from, ...s.args)) if (decides(db, u, a, r)) out.push({ collection: c.id, type: c.one, id: r.id, code: r.code, title: labelOf(db, c, r), by: userName(db, r.created_by), at: r.created_at, own: a.notSelf && r.created_by === u.id, amount: r.amount ? `${r.currency} ${r.amount.toFixed(2)}` : c.id.startsWith("purchase") ? `${r.currency} ${lineTotal(r.lines).toFixed(2)}` : r.qty ? `${r.qty} ${r.unit || ""}` : "" });
  }
  return out;
}
/** Saves the attendance sheet of one activity in one go. */
export function saveAttendance(db, u, activityId, present) {
  const c = COLLECTIONS.attendance; need(u, c, "c"); if (!Array.isArray(present) || present.length > 2000) throw new UserError("Nothing to save.");
  return tx(db, () => {
    const act = fetchRow(db, u, COLLECTIONS.activities, activityId), t = now(), st = db.prepare("INSERT INTO p_attendance (activity_id, beneficiary_id, present, created_by, updated_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (activity_id, beneficiary_id) WHERE archived_at IS NULL DO UPDATE SET present = excluded.present, updated_by = excluded.updated_by, updated_at = excluded.updated_at");
    const allowed = new Set(db.prepare("SELECT id FROM p_beneficiaries WHERE project_id = ?").all(act.project_id).map((x) => x.id)); let n = 0;
    for (const p of present) { const bid = Number(p.id); if (!allowed.has(bid)) throw new UserError("One participant belongs to a different project."); st.run(act.id, bid, p.present ? 1 : 0, u.id, u.id, t, t); if (p.present) n++; }
    audit(db, actorName(u), "attendance", "activities", act.id, { present: n, of: present.length }); return { present: n, of: present.length };
  });
}
export function attendanceSheet(db, u, activityId) {
  need(u, COLLECTIONS.attendance, "r"); const act = fetchRow(db, u, COLLECTIONS.activities, activityId);
  const people = db.prepare("SELECT b.id, b.code, b.name, b.sex, b.age_band, a.present FROM p_beneficiaries b LEFT JOIN p_attendance a ON a.beneficiary_id = b.id AND a.activity_id = ? AND a.archived_at IS NULL WHERE b.project_id = ? AND b.archived_at IS NULL AND (b.status = 'active' OR a.id IS NOT NULL) ORDER BY b.name").all(act.id, act.project_id);
  audit(db, actorName(u), "view_personal_details", "activities", act.id, "attendance sheet");
  return { activity: { id: act.id, title: act.title, date: act.date }, people: people.map((p) => ({ ...p, present: p.present === null ? null : !!p.present })) };
}

/* ------------------------------ export and import ------------------------------ */
/** Rows for a spreadsheet. Personal details of participants are never included. */
export function exportRows(db, u, id, params) {
  const c = collection(id); if (!can(u, c, "x")) throw deny();
  const { rows } = list(db, u, id, { ...params, limit: 5000 }), fs = c.fields.filter((f) => !f.private && f.type !== "image");
  const stat = Object.fromEntries((c.statuses || []).map((s) => [s[0], s[1]]));
  const head = [...(c.code ? ["Code"] : []), ...fs.map((f) => f.label), ...Object.values(c.computed || {}), ...(c.statuses ? ["Status"] : []), "Entered by", "Entered on"];
  const body = rows.map((r) => [...(c.code ? [r.code] : []), ...fs.map((f) => { const v = r[f.name]; if (v === null || v === undefined) return ""; if (["ref", "user", "product"].includes(f.type)) return r._labels[f.name] || ""; if (f.type === "select") return optLabel(f, v); if (f.type === "bool") return v ? "Yes" : "No"; if (f.type === "lines") return v.map((l) => `${l.qty} ${l.unit} ${l.what}`).join("; "); return v; }),
    ...Object.keys(c.computed || {}).map((k) => r[k] ?? ""), ...(c.statuses ? [stat[r.status] || r.status] : []), r._labels.created_by, r.created_at.slice(0, 10)]);
  audit(db, actorName(u), "export", id, "", { rows: body.length });
  return { title: c.label, head, body };
}
export const importable = (u, c) => can(u, c, "c") && !c.noCreate && !c.hidden && !c.fields.some((f) => f.type === "lines" && f.required) && c.id !== "leave_requests";
/** Adds many records from a spreadsheet. Either every row is right and all are saved, or nothing is. */
export function importRows(db, cfg, u, id, rows, dryRun) {
  const c = collection(id); if (!importable(u, c)) throw deny();
  if (!Array.isArray(rows) || rows.length < 2) throw new UserError("The file needs a heading row and at least one record."); if (rows.length > 1001) throw new UserError("Import up to 1,000 rows at a time.");
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s*\*$/, ""), cols = rows[0].map((h) => c.fields.find((f) => !f.system && (norm(f.label) === norm(h) || f.name === norm(h))));
  const missing = c.fields.filter((f) => f.required && !f.system && f.default === undefined && !cols.includes(f)); if (missing.length) throw new UserError(`These columns are missing: ${missing.map((f) => f.label).join(", ")}.`);
  const cache = {}, find = (f, s) => {
    const src = f.type === "user" ? "users" : f.type === "product" ? "products" : f.to, o = (cache[src] ||= options(db, u, src)), t = norm(s), code = f.type === "ref" ? db.prepare(`SELECT id FROM p_${f.to} WHERE lower(code) = ?`).get(t) : null;
    const hits = o.filter((x) => norm(x.label) === t || (f.to === "crop_cycles" && norm(x.label).startsWith(`${t} `))); if (code && o.some((x) => x.id === code.id)) return code.id;
    if (hits.length > 1) throw new UserError(`${f.label}: "${s}" matches more than one record. Use its code.`); if (!hits.length) throw new UserError(`${f.label}: "${s}" was not found.`); return hits[0].id;
  };
  const errors = []; let done = 0; const STOP = Symbol("stop");
  try {
    tx(db, () => {
      rows.slice(1).forEach((row, i) => {
        if (!row.some((x) => String(x ?? "").trim())) return;
        try {
          const v = {}; cols.forEach((f, n) => { const s = String(row[n] ?? "").trim(); if (!f || !s) return; v[f.name] = ["ref", "user", "product"].includes(f.type) ? find(f, s) : f.type === "select" ? f.options.find((o) => norm(o[0]) === norm(s) || norm(o[1]) === norm(s))?.[0] ?? s : f.type === "bool" ? /^(yes|y|true|1)$/i.test(s) : f.type === "date" && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s) ? s.split("/").reverse().map((x) => x.padStart(2, "0")).join("-") : s; });
          create(db, cfg, u, id, v, { inTx: true }); done++;
        } catch (e) { if (!(e instanceof UserError)) throw e; errors.push({ row: i + 2, error: e.message }); }
      });
      if (errors.length || dryRun) throw STOP;
      audit(db, actorName(u), "import", id, "", { rows: done });
    });
  } catch (e) { if (e !== STOP) throw e; }
  return { ok: !errors.length, saved: !errors.length && !dryRun, rows: done, errors: errors.slice(0, 50), ignored: rows[0].filter((_, n) => !cols[n]).map(String) };
}

/** Describes to the screen what this person may see and do. */
export function describe(u) {
  const col = Object.values(COLLECTIONS).filter((c) => canRead(u, c)).map((c) => ({
    id: c.id, module: c.module, label: c.label, one: c.one, list: c.list, hidden: !!c.hidden, offline: !!c.offline, posted: !!c.posted, code: !!c.code, private: !!c.private, attach: c.attach !== false, statuses: c.statuses || null, statusField: c.statusField || null, computed: c.computed || {}, hasDate: !!c.byName.date,
    fields: c.fields.map((f) => (f.type === "select" ? { ...f, options: f.options.map((o) => [o[0], o[1], !!o[2]?.system]) } : f)), actions: Object.fromEntries(Object.entries(c.actions || {}).map(([k, a]) => [k, { label: a.label, note: a.note || false, danger: !!a.danger, input: a.input || null, confirm: a.confirm || null, offline: !!a.offline }])),
    can: { create: can(u, c, "c") && !c.noCreate, edit: can(u, c, "u"), archive: can(u, c, "a"), export: can(u, c, "x"), import: importable(u, c) },
  }));
  return { modules: Object.entries(MODULES).filter(([id]) => col.some((c) => c.module === id && !c.hidden)).map(([id, m]) => ({ id, ...m })), collections: col };
}
export { SIGNED, fetchRow };
