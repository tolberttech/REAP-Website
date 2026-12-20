// Resets the admin password. Usage:  NEW_ADMIN_PASSWORD='a long new password' npm run reset-password
import fs from "node:fs";
import { loadConfig } from "./config.js";
import { openDb, audit } from "./db.js";
import { hashPassword, checkPasswordStrength } from "./security.js";

if (fs.existsSync(".env")) process.loadEnvFile(".env");
const pw = process.env.NEW_ADMIN_PASSWORD || "";
try { checkPasswordStrength(pw); } catch (e) { console.error(`Set NEW_ADMIN_PASSWORD first. ${e.message}`); process.exit(1); }
const cfg = loadConfig();
const db = openDb(cfg.dataDir);
const row = db.prepare("SELECT pw_version FROM admin WHERE id = 1").get();
if (!row) { console.error("No admin account yet. Start the server once with ADMIN_PASSWORD set."); process.exit(1); }
db.prepare("UPDATE admin SET password_hash = ?, pw_version = ?, updated_at = ? WHERE id = 1").run(hashPassword(pw), row.pw_version + 1, new Date().toISOString());
audit(db, "operator", "password_reset", "admin", "", "via command line");
console.log("Admin password reset. All signed-in sessions have been ended.");
db.close();
