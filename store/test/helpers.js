import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/app.js";

export async function startServer(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "reap-store-test-"));
  const cfg = loadConfig({
    DATA_DIR: dataDir, ADMIN_PASSWORD: "correct-horse-battery", SESSION_SECRET: "test-secret-test-secret", CHAT_PROVIDER: "mock",
    ALLOWED_ORIGINS: "http://site.test", CUSTOMER_CHAT_DAILY_LIMIT: "300", ORDER_LIMIT_PER_HOUR: "1000", CHAT_RATE_PER_5MIN: "1000", ...extraEnv,
  });
  const ctl = await createApp(cfg);
  const server = await new Promise((r) => { const s = ctl.app.listen(0, "127.0.0.1", () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const call = async (method, url, { json, headers = {}, body, auth = true, csrf = true } = {}) => {
    const h = { ...headers };
    if (json !== undefined) h["content-type"] = "application/json";
    if (auth && cookie) h.cookie = cookie;
    if (csrf && method !== "GET") h["x-reap-admin"] = "1";
    const res = await fetch(base + url, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
    const sc = res.headers.get("set-cookie"); if (sc && sc.startsWith("reap_admin=") && !sc.includes("Max-Age=0")) cookie = sc.split(";")[0];
    const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers, raw: text };
  };
  const login = () => call("POST", "/admin/api/login", { json: { password: "correct-horse-battery" } });
  const pub = (method, url, json, extra = {}) => call(method, url, { json, auth: false, csrf: false, ...extra });
  return { cfg, ...ctl, llm: ctl.llm, server, base, call, login, pub, get cookie() { return cookie; }, clearCookie() { cookie = ""; },
    async stop() { await new Promise((r) => server.close(r)); ctl.close(); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}
