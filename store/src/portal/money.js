import { UserError } from "../errors.js";
import { nextCode } from "./db.js";

const r2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

export function insertTransaction(db, v, userId) {
  const t = new Date().toISOString();
  v = { status: "posted", method: "other", ...v, code: nextCode(db, "TXN"), created_by: userId, updated_by: userId, created_at: t, updated_at: t };
  const k = Object.keys(v);
  return Number(db.prepare(`INSERT INTO p_transactions (${k.map((x) => `"${x}"`).join(",")}) VALUES (${k.map(() => "?").join(",")})`).run(...k.map((x) => v[x])).lastInsertRowid);
}
const METHOD = { mobile_money: "mobile_money", bank_transfer: "bank", bank: "bank", cash: "cash", cheque: "cheque" };
const farm = (db) => db.prepare("SELECT id FROM p_cost_centres WHERE fund = 'commercial' AND archived_at IS NULL ORDER BY id LIMIT 1").get()?.id;
const account = (db, number, kind) => (db.prepare("SELECT id FROM p_accounts WHERE number = ? AND kind = ?").get(number, kind) || db.prepare("SELECT id FROM p_accounts WHERE kind = ? ORDER BY id LIMIT 1").get(kind))?.id;

export const orderPayments = (db, orderId) => db.prepare("SELECT id, at, amount, currency, method, reference, actor FROM order_payments WHERE order_id = ? ORDER BY id").all(orderId);
/** What is still owed on an order, per currency. Currencies are never added together. */
export function orderBalance(db, o) {
  const totals = typeof o.totals_json === "string" ? JSON.parse(o.totals_json) : o.totals, out = {};
  const paid = {}; for (const p of orderPayments(db, o.id)) paid[p.currency] = (paid[p.currency] || 0) + p.amount;
  for (const [c, v] of Object.entries(totals)) out[c] = r2(v - (paid[c] || 0));
  return { due: out, paid: Object.fromEntries(Object.entries(paid).map(([c, v]) => [c, r2(v)])) };
}
/** Records money received for an order and posts it as commercial farm income. Call inside a transaction. */
export function receiveForOrder(db, o, { amount, currency, method = "", reference = "", actor = "admin" }, userId = null) {
  const tid = insertTransaction(db, { date: today(), kind: "income", description: `Order ${o.ref}`, amount: r2(amount), currency, account_id: account(db, "4000", "income"), cost_centre_id: farm(db), party: o.customer_name, method: METHOD[method] || "other", reference, order_ref: o.ref }, userId);
  db.prepare("INSERT INTO order_payments (order_id, at, amount, currency, method, reference, actor, transaction_id) VALUES (?,?,?,?,?,?,?,?)").run(o.id, new Date().toISOString(), r2(amount), currency, method, reference || "", actor, tid);
}
/** Called when an order is marked paid: whatever was still owed is recorded as received. */
export function settleOrder(db, o, actor, only = null, userId = null) {
  const due = Object.entries(orderBalance(db, o).due).filter(([, v]) => v > 0);
  if (only !== null && due.length === 1) due[0][1] = Math.min(only, due[0][1]); // the amount that really arrived
  for (const [currency, amount] of due) receiveForOrder(db, o, { amount, currency, method: o.payment_method || "", reference: o.payment_reference || "", actor }, userId);
}
/** Called when a refund is given: money received is recorded as paid back. */
export function refundOrder(db, o, actor, userId = null) {
  for (const [currency, amount] of Object.entries(orderBalance(db, o).paid)) {
    if (amount <= 0) continue;
    const tid = insertTransaction(db, { date: today(), kind: "expense", description: `Refund for order ${o.ref}`, amount, currency, account_id: account(db, "5800", "expense"), cost_centre_id: farm(db), party: o.customer_name, method: METHOD[o.payment_method] || "other", order_ref: o.ref }, userId);
    db.prepare("INSERT INTO order_payments (order_id, at, amount, currency, method, reference, actor, transaction_id) VALUES (?,?,?,?,?,?,?,?)").run(o.id, new Date().toISOString(), -amount, currency, "refund", "", actor, tid);
  }
}

/** Rules every hand-entered transaction must pass. Returns the status it starts with. */
export function checkTransaction(db, v, settings) {
  const cc = (id) => db.prepare("SELECT * FROM p_cost_centres WHERE id = ?").get(id);
  const from = cc(v.cost_centre_id), project = v.project_id ? db.prepare("SELECT * FROM p_projects WHERE id = ?").get(v.project_id) : null;
  if (project && from.fund !== "ngo") throw new UserError("Project money must use an NGO cost centre, so donor and commercial funds stay separate.");
  if (v.kind === "transfer") {
    if (!v.to_cost_centre_id || v.to_cost_centre_id === v.cost_centre_id) throw new UserError("Choose a different cost centre to transfer to.");
    if (project?.restricted && cc(v.to_cost_centre_id).fund !== "ngo") throw new UserError(`${project.name} has restricted donor funds. They can't be moved out of NGO programmes.`);
    v.account_id = null; return "pending";
  }
  v.to_cost_centre_id = null;
  const acc = v.account_id && db.prepare("SELECT * FROM p_accounts WHERE id = ?").get(v.account_id);
  if (!acc) throw new UserError("Choose an account.");
  if (acc.kind !== v.kind) throw new UserError(`${acc.name} is ${acc.kind === "income" ? "a money-in" : "a money-out"} account.`);
  const limit = v.currency === "LRD" ? settings.approval_lrd : settings.approval_usd;
  return v.kind === "expense" && v.amount >= limit ? "pending" : "posted";
}

const COUNTED = "status IN ('posted','reversed','reversal')";
/** Income and spending for a period. fund: commercial | ngo | admin | "" (all, shown side by side). */
export function financeReport(db, { from, to, fund = "" }) {
  const w = `t.${COUNTED} AND t.date BETWEEN ? AND ?`;
  const rows = db.prepare(`SELECT c.id AS cost_centre_id, c.name AS cost_centre, c.fund, t.currency,
      SUM(CASE WHEN t.kind='income' THEN t.amount ELSE 0 END) AS income, SUM(CASE WHEN t.kind='expense' THEN t.amount ELSE 0 END) AS expense,
      SUM(CASE WHEN t.kind='transfer' THEN -t.amount ELSE 0 END) AS transfers, COUNT(*) AS entries
    FROM p_transactions t JOIN p_cost_centres c ON c.id = t.cost_centre_id WHERE ${w} GROUP BY c.id, t.currency`).all(from, to);
  for (const x of db.prepare(`SELECT c.id AS cost_centre_id, c.name AS cost_centre, c.fund, t.currency, SUM(t.amount) AS n FROM p_transactions t JOIN p_cost_centres c ON c.id = t.to_cost_centre_id WHERE t.kind='transfer' AND ${w} GROUP BY c.id, t.currency`).all(from, to)) {
    const r = rows.find((y) => y.cost_centre_id === x.cost_centre_id && y.currency === x.currency);
    if (r) r.transfers += x.n; else rows.push({ ...x, n: undefined, income: 0, expense: 0, transfers: x.n, entries: 0 });
  }
  const by = (sql, ...a) => db.prepare(sql).all(from, to, ...a).map((r) => ({ ...r, amount: r2(r.amount) }));
  const f = fund ? "AND c.fund = ?" : "", args = fund ? [fund] : [];
  return {
    centres: rows.filter((r) => !fund || r.fund === fund).map((r) => ({ ...r, income: r2(r.income), expense: r2(r.expense), transfers: r2(r.transfers), net: r2(r.income - r.expense + r.transfers) })).sort((a, b) => a.cost_centre.localeCompare(b.cost_centre) || a.currency.localeCompare(b.currency)),
    accounts: by(`SELECT a.number, a.name, a.kind, c.fund, t.currency, SUM(t.amount) AS amount FROM p_transactions t JOIN p_accounts a ON a.id = t.account_id JOIN p_cost_centres c ON c.id = t.cost_centre_id WHERE ${w} ${f} GROUP BY a.id, c.fund, t.currency ORDER BY a.number`, ...args),
    projects: by(`SELECT p.name, t.kind, t.currency, SUM(t.amount) AS amount FROM p_transactions t JOIN p_projects p ON p.id = t.project_id JOIN p_cost_centres c ON c.id = t.cost_centre_id WHERE t.kind != 'transfer' AND ${w} ${f} GROUP BY p.id, t.kind, t.currency ORDER BY p.name`, ...args),
    months: by(`SELECT substr(t.date,1,7) AS month, t.kind, c.fund, t.currency, SUM(t.amount) AS amount FROM p_transactions t JOIN p_cost_centres c ON c.id = t.cost_centre_id WHERE t.kind != 'transfer' AND ${w} ${f} GROUP BY month, t.kind, c.fund, t.currency ORDER BY month`, ...args),
  };
}
/** Money in minus money out since the records began, per fund and currency. */
export function cashPosition(db) {
  return db.prepare(`SELECT c.fund, x.currency, ROUND(SUM(x.n), 2) AS amount FROM (
    SELECT cost_centre_id AS cc, currency, CASE WHEN kind='income' THEN amount ELSE -amount END AS n FROM p_transactions WHERE ${COUNTED}
    UNION ALL SELECT to_cost_centre_id, currency, amount FROM p_transactions WHERE kind='transfer' AND ${COUNTED}) x JOIN p_cost_centres c ON c.id = x.cc GROUP BY c.fund, x.currency`).all();
}
export function budgetUsed(db, b) {
  const w = ["t.kind = 'expense'", `t.${COUNTED}`, "substr(t.date,1,4) = ?", "t.currency = ?", "t.cost_centre_id = ?"], a = [String(b.year), b.currency, b.cost_centre_id];
  if (b.project_id) { w.push("t.project_id = ?"); a.push(b.project_id); }
  if (b.account_id) { w.push("t.account_id = ?"); a.push(b.account_id); }
  return r2(db.prepare(`SELECT COALESCE(SUM(t.amount),0) AS n FROM p_transactions t WHERE ${w.join(" AND ")}`).get(...a).n);
}
