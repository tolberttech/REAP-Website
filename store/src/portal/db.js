import { COLLECTIONS } from "./collections.js";

const TYPE = { int: "INTEGER", num: "REAL", bool: "INTEGER", ref: "INTEGER", user: "INTEGER", product: "INTEGER" };
const q = (s) => `"${s}"`;

const SYSTEM = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', role TEXT NOT NULL,
  password_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 1, temp_expires TEXT, active INTEGER NOT NULL DEFAULT 1,
  totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0, totp_last INTEGER NOT NULL DEFAULT 0, recovery_json TEXT NOT NULL DEFAULT '[]',
  last_login_at TEXT, last_seen_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, mfa_ok INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attachments (id INTEGER PRIMARY KEY AUTOINCREMENT, collection TEXT NOT NULL, record_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, file TEXT NOT NULL, created_by INTEGER, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_attachments ON attachments(collection, record_id);
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, at TEXT NOT NULL, text TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', dedupe TEXT, read_at TEXT, UNIQUE (user_id, dedupe));
CREATE TABLE IF NOT EXISTS order_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id), at TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, method TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL, transaction_id INTEGER);
CREATE INDEX IF NOT EXISTS idx_order_payments ON order_payments(order_id);
CREATE TABLE IF NOT EXISTS portal_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS backups (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, file TEXT NOT NULL, size INTEGER NOT NULL, encrypted INTEGER NOT NULL, verified INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS board_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, period TEXT NOT NULL, body TEXT NOT NULL, shared_by TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
`;

/** Creates the tables. New fields added to collections.js later are added as columns; nothing is ever dropped. */
export function initPortalTables(db) {
  db.exec(SYSTEM);
  for (const c of Object.values(COLLECTIONS)) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${c.table} (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, client_id TEXT UNIQUE, status TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_by INTEGER REFERENCES users(id), updated_at TEXT NOT NULL, archived_at TEXT, note TEXT NOT NULL DEFAULT '')`);
    const have = new Set(db.prepare(`PRAGMA table_info(${c.table})`).all().map((x) => x.name));
    for (const f of c.fields) {
      if (have.has(f.name)) continue;
      const fk = f.type === "ref" ? ` REFERENCES p_${f.to}(id)` : f.type === "user" ? " REFERENCES users(id)" : "";
      db.exec(`ALTER TABLE ${c.table} ADD COLUMN ${q(f.name)} ${TYPE[f.type] || "TEXT"}${fk}`);
      if (f.type === "ref") db.exec(`CREATE INDEX IF NOT EXISTS idx_${c.table}_${f.name} ON ${c.table}(${q(f.name)})`);
    }
    if (c.unique) db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_${c.table} ON ${c.table}(${c.unique.map(q).join(",")}) WHERE archived_at IS NULL`);
  }
  // Starting structure only. These are categories, not data; REAP can rename them.
  const t = new Date().toISOString();
  const seed = (id, rows) => {
    const c = COLLECTIONS[id];
    if (db.prepare(`SELECT 1 FROM ${c.table} LIMIT 1`).get()) return;
    for (const r of rows) { const k = Object.keys(r); db.prepare(`INSERT INTO ${c.table} (${k.map(q).join(",")}, created_at, updated_at) VALUES (${k.map(() => "?").join(",")}, ?, ?)`).run(...Object.values(r), t, t); }
  };
  seed("cost_centres", [{ name: "Commercial farm", short: "COM", fund: "commercial" }, { name: "NGO programmes", short: "NGO", fund: "ngo" }, { name: "Administration", short: "ADM", fund: "admin" }]);
  seed("accounts", [["4000", "Farm sales", "income"], ["4100", "Grants and donations", "income"], ["4200", "School and training fees", "income"], ["4900", "Other income", "income"], ["5000", "Seeds and farm inputs", "expense"], ["5100", "Animal feed and veterinary", "expense"], ["5200", "Wages and stipends", "expense"], ["5300", "Transport and fuel", "expense"], ["5400", "Repairs and equipment", "expense"], ["5500", "Programme supplies", "expense"], ["5600", "Food and feeding program", "expense"], ["5700", "Office, internet and power", "expense"], ["5800", "Customer refunds", "expense"], ["5900", "Other spending", "expense"]].map(([number, name, kind]) => ({ number, name, kind })));
}

export const PORTAL_DEFAULTS = {
  approval_usd: 50, approval_lrd: 10000, // money out at or above this waits for approval
  mfa_roles: ["admin", "ed", "finance"], retention_years: 5, sales_target_usd: 0,
};
export function portalSettings(db) {
  const out = { ...PORTAL_DEFAULTS };
  for (const r of db.prepare("SELECT key, value FROM portal_settings").all()) if (r.key in out) out[r.key] = JSON.parse(r.value);
  return out;
}
export function nextCode(db, prefix) {
  const y = new Date().getUTCFullYear(), k = `${prefix}:${y}`;
  const n = db.prepare("INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value").get(k).value;
  return `${prefix}-${y}-${String(n).padStart(4, "0")}`;
}
/** In-app notifications to people, or to everyone with a role. `dedupe` stops the same reminder repeating. */
export function notify(db, { users = [], roles = [], except = null, text, link = "", dedupe = null }) {
  const ids = new Set(users.filter(Boolean));
  for (const r of roles) for (const u of db.prepare("SELECT id FROM users WHERE role = ? AND active = 1").all(r)) ids.add(u.id);
  ids.delete(except);
  const st = db.prepare("INSERT OR IGNORE INTO notifications (user_id, at, text, link, dedupe) VALUES (?,?,?,?,?)");
  for (const id of ids) st.run(id, new Date().toISOString(), text.slice(0, 300), link, dedupe);
}
