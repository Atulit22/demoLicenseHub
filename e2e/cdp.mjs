// A tiny Chrome DevTools Protocol driver (no dependencies): launches Edge headless, exposes goto / js / waitFor / type helpers.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EDGE = process.env.E2E_BROWSER ?? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(port = 9333, width = 1280, height = 900) {
  const dir = mkdtempSync(join(tmpdir(), "cdp-edge-"));
  // E2E_BROWSER_ARGS: extra flags, space separated, opt-in (CI on Linux sets --no-sandbox, see .github/workflows/ci.yml). Nothing is added by default.
  const extra = (process.env.E2E_BROWSER_ARGS ?? "").split(" ").map((s) => s.trim()).filter(Boolean);
  const proc = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, `--window-size=${width},${height}`, "--no-first-run", "--disable-gpu", ...extra, "about:blank"], { stdio: "ignore" });
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  if (!target) throw new Error("browser did not start");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); if (d.error) p.rej(new Error(d.error.message)); else p.res(d.result); }
    else if (d.method === "Runtime.consoleAPICalled") logs.push(`${d.params.type}: ${d.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    else if (d.method === "Runtime.exceptionThrown") logs.push(`exception: ${d.params.exceptionDetails.text} ${d.params.exceptionDetails.exception?.description ?? ""}`);
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Page.enable"); await send("Runtime.enable");

  const js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("js error: " + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
    return r.result.value;
  };
  const api = {
    logs, js, send,
    async goto(url) { await send("Page.navigate", { url }); await sleep(400); await api.waitFor("document.readyState === 'complete'", 60000); },
    async waitFor(expr, timeout = 30000, label = expr) {
      const t0 = Date.now();
      for (;;) {
        try { if (await js(`!!(${expr})`)) return; } catch { /* page navigating */ }
        if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${label}`);
        await sleep(250);
      }
    },
    url: () => js("location.pathname + location.search"),
    text: () => js("document.body.innerText"),
    // React-controlled inputs need the native setter plus an input event.
    async fill(selector, value) {
      await js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ${selector}'); const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true; })()`);
    },
    click: (selector) => js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('no ${selector}'); el.click(); return true; })()`),
    clickText: (text, tag = "button,a") => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(tag)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el) throw new Error('no element with text ${text}'); el.click(); return true; })()`),
    async screenshot(file) { const r = await send("Page.captureScreenshot", { format: "png" }); (await import("node:fs")).writeFileSync(file, Buffer.from(r.data, "base64")); },
    async close() { try { await send("Browser.close"); } catch { /* closing */ } ws.close(); proc.kill(); },
  };
  return api;
}
