// A real Chrome or Edge on the viewer, with no packages: a static server for the viewer and a few
// saved scenes, and a thin client for the browser's debug protocol (Node 22 or later).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const VIEWER = join(ROOT, "src", "agrisim", "viewer3d");
const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png",
};
const BROWSERS = [
  process.env.PHOTOREAL_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

/** Serves the viewer, and `scenes` (a folder of <name>/scene.json) under /scenes/. */
export async function serve(scenes) {
  const log = [];
  const blocked = new Set();
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const [base, rel] = path.startsWith("/scenes/") ? [resolve(scenes), path.slice(8)] : [VIEWER, path === "/" ? "index.html" : path.slice(1)];
    const file = resolve(base, rel);
    log.push(path);
    try {
      if (!file.startsWith(base + sep) || [...blocked].some((b) => path.includes(b))) throw new Error("no");
      const body = await readFile(file);
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${server.address().port}`, log, blocked, close: () => server.close() };
}

export async function launch({ width = 1280, height = 720 } = {}) {
  const program = BROWSERS.find((p) => p && existsSync(p));
  if (!program) throw new Error("No Chrome or Edge found. Set PHOTOREAL_BROWSER to its path.");
  const profile = await mkdtemp(join(tmpdir(), "photoreal-"));
  const child = spawn(program, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars",
    "--ignore-gpu-blocklist", "--enable-gpu", `--window-size=${width},${height}`, "--force-device-scale-factor=1", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const address = await new Promise((ok, no) => {
    let text = "";
    child.stderr.on("data", (d) => {
      text += d;
      const m = /ws:\/\/\S+/.exec(text);
      if (m) ok(m[0]);
    });
    child.on("exit", () => no(new Error(`The browser closed: ${text.slice(-300)}`)));
  });
  const socket = new WebSocket(address);
  await new Promise((ok, no) => ((socket.onopen = ok), (socket.onerror = no)));
  let id = 0;
  const waiting = new Map();
  const listeners = [];
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const { ok, no } = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) no(new Error(m.error.message));
      else ok(m.result);
    } else listeners.forEach((f) => f(m));
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((ok, no) => {
      waiting.set(++id, { ok, no });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  async function page({ w = width, h = height, mobile = false, init = "" } = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const problems = [];
    listeners.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
        problems.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
      }
    });
    await call("Runtime.enable");
    await call("Page.enable");
    await call("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    if (init) await call("Page.addScriptToEvaluateOnNewDocument", { source: init });
    const run = async (expression) => {
      const r = await call("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (condition, ms = 150000, what = condition) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await run(`return !!(${condition})`).catch(() => false)) return;
        await new Promise((ok) => setTimeout(ok, 150));
      }
      throw new Error(`Timed out waiting for ${what}. Page said: ${problems.slice(-3).join(" | ")}`);
    };
    return {
      call,
      run,
      until,
      problems,
      open: async (url) => {
        await call("Page.navigate", { url });
        await until("window.viewer && document.querySelector('#loadSteps [data-step=\"first\"]')?.className !== 'now'");
      },
      shot: async () => Buffer.from((await call("Page.captureScreenshot", { format: "jpeg", quality: 92 })).data, "base64"),
      close: () => send("Target.closeTarget", { targetId }),
    };
  }
  return {
    page,
    async close() {
      await send("Browser.close").catch(() => {});
      await new Promise((ok) => (child.exitCode == null ? child.on("exit", ok) : ok()));
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
    },
  };
}
