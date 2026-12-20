import fs from "node:fs";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

if (fs.existsSync(".env")) process.loadEnvFile(".env");
const cfg = loadConfig();
const { app } = await createApp(cfg);
app.listen(cfg.port, () => {
  console.log(`[store] REAP Store running on port ${cfg.port}`);
  console.log(`[store] Admin panel: /admin   Chat assistants: ${cfg.chatProvider === "anthropic" ? "on (Claude)" : cfg.chatProvider === "mock" ? "TEST MODE (mock)" : "off (no ANTHROPIC_API_KEY)"}`);
});
