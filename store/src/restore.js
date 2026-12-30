// Restores a backup into an EMPTY folder.
// Usage:  BACKUP_KEY='...' npm run restore -- path/to/file.reapbackup path/to/empty-folder
import fs from "node:fs";
import { restoreBackup, verifyBackup } from "./portal/backup.js";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
const [file, target] = process.argv.slice(2);
if (!file || !target) { console.error("Usage: npm run restore -- <backup file> <empty folder>"); process.exit(1); }
try { const v = verifyBackup(file, process.env.BACKUP_KEY || ""); fs.mkdirSync(target, { recursive: true }); restoreBackup(file, process.env.BACKUP_KEY || "", target); console.log(`Restored: ${v.users} accounts, ${v.orders} orders, ${v.files} files. Start the server with DATA_DIR=${target}`); }
catch (e) { console.error(`Could not restore: ${e.message}`); process.exit(1); }
