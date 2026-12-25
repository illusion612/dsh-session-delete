import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));
// 必须在导入路由模块之前设置 DSH_HOME，模块常量在加载时求值
const TEST_HOME = mkdtempSync(join(tmpdir(), "dshsd-routes-"));
process.env.DSH_HOME = TEST_HOME;
mkdirSync(join(TEST_HOME, "storages"), { recursive: true });
writeFileSync(join(TEST_HOME, "storages", "workspace.json"), JSON.stringify({
  unit: { name: "workspace", version: 2 },
  global: { initialized: true, workspaceIds: [], archivedSessionIds: [], pinnedSessionIds: [] },
  tables: { workspaces: {} },
}));
const bundlePath = join(tmpdir(), `dsh-session-delete-routes-${process.pid}.mjs`);
buildSync({
  entryPoints: [join(ROOT, "src", "routes.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: bundlePath,
});
const routesMod = await import("file://" + bundlePath.replace(/\\/g, "/"));
const host = await import("file://" + join(ROOT, "dist", "index.mjs").replace(/\\/g, "/"));

function makeReq(method, headers, body) {
  const req = new EventEmitter();
  req.method = method;
  req.headers = headers;
  req.destroy = () => {};
  setTimeout(() => {
    req.emit("data", Buffer.from(body ?? ""));
    req.emit("end");
  }, 0);
  return req;
}

function makeRes() {
  const res = new EventEmitter();
  res.headersSent = false;
  res.code = 0;
  res.headers = {};
  res.text = "";
  res.writeHead = (code, headers) => { res.code = code; res.headers = headers; res.headersSent = true; };
  res.end = (text) => {
    res.text = text || "";
    res.emit("finish");
  };
  res.done = new Promise((resolve) => res.on("finish", () => resolve({
    code: res.code, headers: res.headers, body: res.text ? JSON.parse(res.text) : null,
  })));
  return res;
}

test("host half exposes Cordis plugin name and apply", () => {
  assert.equal(host.name, "dsh-session-delete");
  assert.equal(typeof host.apply, "function");
});

test("sameOrigin rejects cross-site", () => {
  assert.equal(routesMod.sameOrigin({ headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" } }), false);
  assert.equal(routesMod.sameOrigin({ headers: { host: "127.0.0.1:6821", origin: "http://127.0.0.1:6821" } }), true);
  assert.equal(routesMod.sameOrigin({ headers: { origin: "dsh-app://host" } }), true);
  assert.equal(routesMod.sameOrigin({ headers: {} }), true);
});

test("routes enforce origin, method, JSON content-type and sessionId validation", async () => {
  try {
    const ctx = { emit() {}, parallel: async () => [], logger: { info() {}, warn() {} } };
    const routes = routesMod.buildRoutes(ctx, () => {});
    const send = async (path, req) => {
      const res = makeRes();
      await routes[path](req, res);
      return res.done;
    };

    const r1 = await send("/dsh-session-delete/api/delete", makeReq("POST", { "sec-fetch-site": "cross-site", "content-type": "application/json" }, '{"sessionId":"session-11111111-2222-4333-8444-555555555555"}'));
    assert.equal(r1.code, 403);
    assert.equal(r1.headers["cache-control"], "no-store");

    const r2 = await send("/dsh-session-delete/api/delete", makeReq("POST", { "content-type": "text/plain" }, "{}"));
    assert.equal(r2.code, 415);

    const r3 = await send("/dsh-session-delete/api/delete", makeReq("POST", { "content-type": "application/json" }, '{"sessionId":"../evil"}'));
    assert.equal(r3.code, 400);

    const r4 = await send("/dsh-session-delete/api/delete", makeReq("GET", {}));
    assert.equal(r4.code, 405);

    const r5 = await send("/dsh-session-delete/api/overview", makeReq("GET", {}));
    assert.equal(r5.code, 200);
    assert.equal(r5.body.ok, true);
    assert.equal(r5.body.config.permanentDelete, false);

    const r6 = await send("/dsh-session-delete/api/config", makeReq("POST", { "content-type": "application/json" }, '{"permanentDelete":true}'));
    assert.equal(r6.code, 200);
    assert.equal(r6.body.config.permanentDelete, true);

    const r7 = await send("/dsh-session-delete/api/config", makeReq("POST", { "content-type": "application/json" }, '{"permanentDelete":"yes"}'));
    assert.equal(r7.code, 400);

    const r8 = await send("/dsh-session-delete/api/sessions", makeReq("GET", {}));
    assert.equal(r8.code, 200);
    assert.deepEqual(r8.body.sessions, []);

    const r9 = await send("/dsh-session-delete/api/delete-batch", makeReq("POST", { "content-type": "application/json" }, '{"items":[]}'));
    assert.equal(r9.code, 400);

    const r10 = await send("/dsh-session-delete/api/delete-batch", makeReq("POST", { "content-type": "application/json" }, '{"items":[{"sessionId":"../evil"}]}'));
    assert.equal(r10.code, 400);

    const r11 = await send("/dsh-session-delete/api/delete-batch", makeReq("POST", { "content-type": "text/plain" }, "{}"));
    assert.equal(r11.code, 415);
  } finally {
    rmSync(TEST_HOME, { recursive: true, force: true });
  }
});
