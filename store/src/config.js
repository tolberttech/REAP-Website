import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function list(v) { return (v || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean); }
function int(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; }

/** Reads settings from the environment at call time so tests can change them. */
export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  const provider = env.CHAT_PROVIDER || (env.GRANDPA_API_KEY ? "grandpa" : "off");
  return {
    production,
    demo: env.DEMO === "1", // practice copy: shows an "Example data" bar
    port: int(env.PORT, 8080),
    dataDir: path.resolve(env.DATA_DIR || path.join(here, "..", "data")),
    portalAdminEmail: (env.PORTAL_ADMIN_EMAIL || "admin@reapwestafrica.org").trim().toLowerCase(),
    storeAdmin: env.STORE_ADMIN !== "0", // the single-password store panel at /admin
    backupKey: env.BACKUP_KEY || "",
    backupDir: env.BACKUP_DIR ? path.resolve(env.BACKUP_DIR) : "",
    autoBackup: env.AUTO_BACKUP !== "0",
    adminPassword: env.ADMIN_PASSWORD || "",
    sessionSecret: env.SESSION_SECRET || "",
    allowedOrigins: list(env.ALLOWED_ORIGINS || "http://localhost:8000,http://127.0.0.1:8000"),
    trustProxy: env.TRUST_PROXY === "1",
    secureCookies: env.SECURE_COOKIES ? env.SECURE_COOKIES === "1" : production,
    chatProvider: provider, // "grandpa" | "mock" | "off"
    grandpaKey: env.GRANDPA_API_KEY || "",
    grandpaBaseUrl: (env.GRANDPA_BASE_URL || "https://libgrandpaai.com/v1").replace(/\/+$/, ""),
    grandpaModel: env.GRANDPA_MODEL || "grandpa-ai",
    grandpaAdminMode: env.GRANDPA_ADMIN_MODE === "code" ? "code" : "chat",
    // Grandpa AI allows 20 requests a minute per key, shared by every visitor and the admin assistant.
    llmPerMinute: int(env.GRANDPA_REQUESTS_PER_MINUTE, 18),
    // Reading aloud costs about US$0.03 per 1,000 characters, so it is capped per day.
    // Spoken questions cost about US$0.001 each; capped per day.
    listenDailyLimit: int(env.LISTEN_DAILY_LIMIT, 300),
    countDailyLimit: int(env.COUNT_DAILY_LIMIT, 60),
    voiceDailyLimit: int(env.VOICE_DAILY_LIMIT, 150),
    customerDailyLimit: int(env.CUSTOMER_CHAT_DAILY_LIMIT, 300),
    // Many customers can share one mobile-network address, so this is generous; it only stops floods.
    orderLimitPerHour: int(env.ORDER_LIMIT_PER_HOUR, 20),
    chatRatePer5Min: int(env.CHAT_RATE_PER_5MIN, 30),
    // Email (optional). Off until SMTP_HOST and MAIL_FROM are set.
    mail: { host: env.SMTP_HOST || "", port: int(env.SMTP_PORT, 587), user: env.SMTP_USER || "", pass: env.SMTP_PASS || "", from: env.MAIL_FROM || "", replyTo: env.MAIL_REPLY_TO || "" },
    siteUrl: (env.SITE_URL || list(env.ALLOWED_ORIGINS).find((o) => o.startsWith("https://")) || "").replace(/\/+$/, ""), // used in links inside emails
    portalUrl: (env.PORTAL_URL || env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, ""),
    serveSiteDir: env.SERVE_SITE_DIR ? path.resolve(env.SERVE_SITE_DIR) : "",
  };
}
