import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));
const DEMO_CWD = ["C:", "Users", "demo", "project"].join("\\");
// CONFIG_PATH 在模块加载时求值，隔离到临时 DSH_HOME 避免受真实用户配置影响
const ENV_HOME = mkdtempSync(join(tmpdir(), "dshsd-env-"));
process.env.DSH_HOME = ENV_HOME;
process.on("exit", () => rmSync(ENV_HOME, { recursive: true, force: true }));
const bundlePath = join(tmpdir(), `dsh-session-delete-core-${process.pid}.mjs`);
buildSync({
  entryPoints: [join(ROOT, "src", "delete-session.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: bundlePath,
});
const core = await import("file://" + bundlePath.replace(/\\/g, "/"));

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "dshsd-test-"));
  const trash = join(home, "session-delete-trash");
  mkdirSync(join(home, "sessions", "--C-Users-demo-project--", "session-11111111-2222-4333-8444-555555555555"), { recursive: true });
  mkdirSync(join(home, "storages", "session_projcache", "sessions"), { recursive: true });
  writeFileSync(join(home, "sessions", "--C-Users-demo-project--", "session-11111111-2222-4333-8444-555555555555", "session.v4.jsonl.zstd"), "log-bytes");
  writeFileSync(join(home, "storages", "session_projcache", "sessions", "session-11111111-2222-4333-8444-555555555555.json"), '{"title":"demo"}');
  const ws = {
    unit: { name: "workspace", version: 2 },
    global: {
      initialized: true,
      defaultWorkspaceId: "ws-1",
      workspaceIds: ["ws-1"],
      archivedSessionIds: ["session-11111111-2222-4333-8444-555555555555"],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        "ws-1": {
          path: DEMO_CWD,
          title: "desktop",
          sessionIds: ["session-11111111-2222-4333-8444-555555555555", "session-other"],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
    },
  };
  writeFileSync(join(home, "storages", "workspace.json"), JSON.stringify(ws, null, 2));
  return { home, trash, wsFile: join(home, "storages", "workspace.json") };
}

function mockCtx(home) {
  const events = [];
  const stopped = [];
  return {
    events,
    stopped,
    emit: (e, ...a) => events.push([e, ...a]),
    parallel: async (e, p) => { stopped.push([e, p]); return []; },
    workspaceRegistry: {
      archiveSession: async (id, opts) => { stopped.push(["archiveSession", id, opts]); },
    },
    sessionQuery: {
      listSessions: async () => [{ header: { id: "session-11111111-2222-4333-8444-555555555555", cwd: DEMO_CWD } }],
    },
    logger: { info() {}, warn() {} },
  };
}

test("validSessionId blocks traversal and accepts DSH session ids", () => {
  assert.equal(core.validSessionId("session-11111111-2222-4333-8444-555555555555"), true);
  assert.equal(core.validSessionId("../secret"), false);
  assert.equal(core.validSessionId("session-..-abc"), false);
  assert.equal(core.validSessionId("session-a/b"), false);
  assert.equal(core.validSessionId(null), false);
});

test("projectKey / encodeSegment match DSH persistence paths", () => {
  assert.equal(core.projectKey(DEMO_CWD), "--C-Users-demo-project--");
  assert.equal(core.encodeSegment(".."), "~002E~002E");
  assert.equal(core.encodeSegment("session-abc"), "session-abc");
});

test("deleteSession moves log + cache to trash, cleans workspace registry and emits removal", async () => {
  const sb = sandbox();
  const ctx = mockCtx(sb.home);
  const id = "session-11111111-2222-4333-8444-555555555555";
  try {
    const res = await core.deleteSession(ctx, { sessionId: id, title: "我的会话" }, sb.home, sb.trash);
    assert.equal(res.ok, true);
    assert.equal(res.permanent, false);
    assert.ok(res.movedToTrash);
    assert.equal(ctx.stopped.length, 1);
    assert.equal(ctx.stopped[0][0], "archiveSession");
    assert.deepEqual(ctx.events[0], ["api-session/removed", id]);
    assert.equal(existsSync(join(sb.home, "sessions", "--C-Users-demo-project--", id)), false);
    assert.equal(existsSync(join(sb.home, "storages", "session_projcache", "sessions", id + ".json")), false);

    const ws = JSON.parse(readFileSync(sb.wsFile, "utf8"));
    assert.equal(ws.global.archivedSessionIds.includes(id), false);
    assert.deepEqual(ws.tables.workspaces["ws-1"].sessionIds, ["session-other"]);

    const trashDirs = readdirSync(sb.trash);
    assert.equal(trashDirs.length, 1);
    const meta = JSON.parse(readFileSync(join(sb.trash, trashDirs[0], "meta.json"), "utf8"));
    assert.equal(meta.sessionId, id);
    assert.equal(meta.title, "我的会话");
    assert.equal(meta.wasArchived, true);
    assert.equal(meta.workspaceId, "ws-1");

    // 还原后日志与登记都回来
    const restored = await core.restoreFromTrash(ctx, trashDirs[0], sb.home, sb.trash);
    assert.equal(restored.ok, true);
    assert.equal(existsSync(join(sb.home, "sessions", "--C-Users-demo-project--", id, "session.v4.jsonl.zstd")), true);
    assert.equal(existsSync(join(sb.home, "storages", "session_projcache", "sessions", id + ".json")), true);
    const ws2 = JSON.parse(readFileSync(sb.wsFile, "utf8"));
    assert.equal(ws2.global.archivedSessionIds.includes(id), true);
    assert.equal(ws2.tables.workspaces["ws-1"].sessionIds.includes(id), true);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("deleteSession permanent=true deletes without trash", async () => {
  const sb = sandbox();
  const ctx = mockCtx(sb.home);
  const id = "session-11111111-2222-4333-8444-555555555555";
  try {
    const res = await core.deleteSession(ctx, { sessionId: id, permanent: true }, sb.home, sb.trash);
    assert.equal(res.ok, true);
    assert.equal(res.permanent, true);
    assert.equal(res.movedToTrash, undefined);
    assert.equal(existsSync(sb.trash), false);
    assert.equal(existsSync(join(sb.home, "sessions", "--C-Users-demo-project--", id)), false);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("deleteSession removes a session known only to sessionQuery (no local artifacts yet)", async () => {
  const sb = sandbox();
  const ctx = mockCtx(sb.home);
  const id = "session-abcd1234-5678-4abc-8def-0123456789ab";
  ctx.sessionQuery.listSessions = async () => [
    { header: { id, cwd: DEMO_CWD, createdAt: 1798196777000 } },
  ];
  try {
    const res = await core.deleteSession(ctx, { sessionId: id, title: "空白会话" }, sb.home, sb.trash);
    assert.equal(res.ok, true);
    assert.deepEqual(res.files, []);
    assert.equal(ctx.stopped.length, 1);
    assert.equal(ctx.stopped[0][0], "archiveSession");
    assert.deepEqual(ctx.events[0], ["api-session/removed", id]);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("deleteSession clears a stale UI-only row without writing to disk", async () => {
  const sb = sandbox();
  const ctx = mockCtx(sb.home);
  const id = "session-deadbeef-0000-4000-8000-000000000000";
  ctx.sessionQuery.listSessions = async () => [];
  try {
    const res = await core.deleteSession(ctx, { sessionId: id }, sb.home, sb.trash);
    assert.equal(res.ok, true);
    assert.equal(res.stale, true);
    assert.deepEqual(res.files, []);
    assert.equal(ctx.stopped.length, 0);
    assert.deepEqual(ctx.events[0], ["api-session/removed", id]);
    const ws = JSON.parse(readFileSync(sb.wsFile, "utf8"));
    assert.equal(ws.global.archivedSessionIds.includes(id), false);
    assert.equal(existsSync(sb.trash), false);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("deleteSession refuses invalid ids without touching files", async () => {
  const sb = sandbox();
  const ctx = mockCtx(sb.home);
  try {
    const res = await core.deleteSession(ctx, { sessionId: "../../evil" }, sb.home, sb.trash);
    assert.equal(res.ok, false);
    assert.equal(ctx.events.length, 0);
    assert.equal(existsSync(join(sb.home, "sessions", "--C-Users-demo-project--", "session-11111111-2222-4333-8444-555555555555")), true);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("listSessions reads titles, archived flags and excludes internal origins", async () => {
  const sb = sandbox();
  const id = "session-11111111-2222-4333-8444-555555555555";
  const id2 = "session-22222222-3333-4444-8555-666666666666";
  writeFileSync(join(sb.home, "storages", "session_projcache", "sessions", id + ".json"), JSON.stringify({
    version: 7, record: { rows: { title: { ver: 1, seq: 4, val: "我的项目讨论" }, sessionListMetadata: { ver: 1, seq: 4, val: { lastPromptAt: 1797388571150 } } } }
  }));
  const ctx = mockCtx(sb.home);
  ctx.sessionQuery.listSessions = async () => [
    { header: { id, cwd: DEMO_CWD, createdAt: 1797388570000 } },
    { header: { id: id2, cwd: DEMO_CWD, createdAt: 1797388571000, origin: "subagent" } },
  ];
  try {
    const sessions = await core.listSessions(ctx, sb.home);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, id);
    assert.equal(sessions[0].title, "我的项目讨论");
    assert.equal(sessions[0].archived, true);
    assert.equal(sessions[0].workspaceId, "ws-1");
    assert.equal(sessions[0].updatedAt, 1797388571150);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});

test("deleteSessionsBatch removes sessions into trash and clears stale rows", async () => {
  const sb = sandbox();
  const id1 = "session-11111111-2222-4333-8444-555555555555";
  const id2 = "session-22222222-3333-4444-8555-666666666666";
  const missing = "session-99999999-8888-4777-8666-555555555555";
  mkdirSync(join(sb.home, "sessions", "--C-Users-demo-project--", id2), { recursive: true });
  writeFileSync(join(sb.home, "sessions", "--C-Users-demo-project--", id2, "session.v4.jsonl.zstd"), "log-bytes-2");
  const ctx = mockCtx(sb.home);
  ctx.sessionQuery.listSessions = async () => [
    { header: { id: id1, cwd: DEMO_CWD } },
    { header: { id: id2, cwd: DEMO_CWD } },
  ];
  try {
    const res = await core.deleteSessionsBatch(ctx, {
      items: [
        { sessionId: id1, title: "会话一", cwd: DEMO_CWD },
        { sessionId: id2, title: "会话二", cwd: DEMO_CWD },
        { sessionId: id1, title: "重复项" },
        { sessionId: "../invalid" },
        { sessionId: missing, title: "不存在" },
      ],
    }, sb.home, sb.trash);
    assert.equal(res.total, 3);
    assert.equal(res.succeeded, 3);
    assert.equal(res.failed, 0);
    assert.equal(res.deleted.find((d) => d.sessionId === missing)?.stale, true);
    assert.equal(ctx.events.length, 3);
    assert.deepEqual(ctx.events.map((e) => e[1]), [id1, id2, missing]);
    assert.equal(readdirSync(sb.trash).length, 2);
    const ws = JSON.parse(readFileSync(sb.wsFile, "utf8"));
    assert.equal(ws.global.archivedSessionIds.length, 0);
    assert.deepEqual(ws.tables.workspaces["ws-1"].sessionIds, ["session-other"]);
  } finally {
    rmSync(sb.home, { recursive: true, force: true });
  }
});
