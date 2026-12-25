// src/index.ts
import { appendFileSync, mkdirSync, statSync, truncateSync } from "node:fs";
import { dirname as dirname2, join as join2 } from "node:path";

// src/delete-session.ts
import { chmodSync, readFileSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
var DSH_HOME = resolve(process.env.DSH_HOME || join(homedir(), ".dsh"));
var TRASH_DIR = join(DSH_HOME, "session-delete-trash");
var CONFIG_PATH = join(DSH_HOME, "session-delete", "config.json");
function validSessionId(id) {
  return typeof id === "string" && /^session-[A-Za-z0-9._-]{8,128}$/.test(id) && !id.includes("..");
}
function encodeSegment(raw) {
  if (raw.length === 0) throw new Error("cannot encode an empty path segment");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    out += ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch) ? ch : "~" + code.toString(16).toUpperCase().padStart(4, "0");
  }
  return out;
}
function decodeSegment(raw) {
  return raw.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}
function projectKey(cwd) {
  if (cwd.length === 0) throw new Error("cannot encode an empty project path");
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += "~" + code.toString(16).toUpperCase().padStart(4, "0");
      separatorRun = false;
    }
  }
  const slug = readable.replace(/^-+/, "") || "root";
  return `--${slug.slice(0, 251)}--`;
}
function within(root, target) {
  const r = resolve(root);
  const t = resolve(target);
  return t === r || t.startsWith(r + sep);
}
async function exists(p) {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}
async function readJson(p) {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch {
    return null;
  }
}
async function writeJsonAtomic(p, value) {
  await mkdir(dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  await rename(tmp, p);
}
function loadConfig() {
  try {
    const v = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    return { permanentDelete: Boolean(v && typeof v === "object" && v.permanentDelete === true) };
  } catch {
    return { permanentDelete: false };
  }
}
async function saveConfig(patch) {
  const next = {
    permanentDelete: typeof patch.permanentDelete === "boolean" ? patch.permanentDelete : loadConfig().permanentDelete
  };
  await writeJsonAtomic(CONFIG_PATH, next);
  try {
    chmodSync(CONFIG_PATH, 384);
  } catch {
  }
  return next;
}
async function findSessionDirs(dshHome, sessionId, cwd) {
  const root = join(dshHome, "sessions");
  const found = /* @__PURE__ */ new Set();
  if (cwd) {
    const exact = join(root, projectKey(cwd), encodeSegment(sessionId));
    if (within(root, exact) && await exists(exact)) found.add(exact);
  }
  let projects = [];
  try {
    projects = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [...found];
  }
  for (const project of projects) {
    const dir = join(root, project, encodeSegment(sessionId));
    if (within(root, dir) && await exists(dir)) found.add(dir);
    const literal = join(root, project, sessionId);
    if (within(root, literal) && await exists(literal)) found.add(literal);
  }
  return [...found];
}
function projCachePath(dshHome, sessionId) {
  return join(dshHome, "storages", "session_projcache", "sessions", sessionId + ".json");
}
async function readWorkspaceRegistration(dshHome, sessionId) {
  const data = await readJson(join(dshHome, "storages", "workspace.json"));
  if (!data) return { wasArchived: false, wasPinned: false };
  const g = data.global || {};
  const wasArchived = Array.isArray(g.archivedSessionIds) && g.archivedSessionIds.includes(sessionId);
  const wasPinned = Array.isArray(g.pinnedSessionIds) && g.pinnedSessionIds.includes(sessionId);
  let workspaceId;
  for (const [id, rec] of Object.entries(data.tables?.workspaces || {})) {
    if (Array.isArray(rec?.sessionIds) && rec.sessionIds.includes(sessionId)) {
      workspaceId = id;
      break;
    }
  }
  return { workspaceId, wasArchived, wasPinned };
}
async function removeFromWorkspaceRegistry(ctx, dshHome, sessionId) {
  const domain = ctx.storageDomain?.get("workspace");
  if (domain?.global && typeof domain.table === "function") {
    const g = domain.global.get() || {};
    const wasArchived2 = Array.isArray(g.archivedSessionIds) && g.archivedSessionIds.includes(sessionId);
    const wasPinned2 = Array.isArray(g.pinnedSessionIds) && g.pinnedSessionIds.includes(sessionId);
    if (wasArchived2 || wasPinned2) {
      await domain.global.set({
        ...g,
        archivedSessionIds: Array.isArray(g.archivedSessionIds) ? g.archivedSessionIds.filter((x) => x !== sessionId) : [],
        pinnedSessionIds: Array.isArray(g.pinnedSessionIds) ? g.pinnedSessionIds.filter((x) => x !== sessionId) : []
      });
    }
    let workspaceId2;
    const table = domain.table("workspaces");
    for (const [id, rec] of [...table.entries()]) {
      if (Array.isArray(rec?.sessionIds) && rec.sessionIds.includes(sessionId)) {
        await table.update(id, (cur) => ({
          ...cur,
          sessionIds: (cur.sessionIds || []).filter((x) => x !== sessionId)
        }));
        workspaceId2 = id;
      }
    }
    return { workspaceId: workspaceId2, wasArchived: wasArchived2, wasPinned: wasPinned2 };
  }
  const file = join(dshHome, "storages", "workspace.json");
  const data = await readJson(file);
  if (!data) return { wasArchived: false, wasPinned: false };
  const global = data.global || {};
  const wasArchived = Array.isArray(global.archivedSessionIds) && global.archivedSessionIds.includes(sessionId);
  const wasPinned = Array.isArray(global.pinnedSessionIds) && global.pinnedSessionIds.includes(sessionId);
  if (wasArchived) global.archivedSessionIds = global.archivedSessionIds.filter((x) => x !== sessionId);
  if (wasPinned) global.pinnedSessionIds = global.pinnedSessionIds.filter((x) => x !== sessionId);
  data.global = global;
  let workspaceId;
  const tables = data.tables || {};
  for (const [id, rec] of Object.entries(tables.workspaces || {})) {
    if (Array.isArray(rec.sessionIds) && rec.sessionIds.includes(sessionId)) {
      rec.sessionIds = rec.sessionIds.filter((x) => x !== sessionId);
      workspaceId = id;
    }
  }
  await writeJsonAtomic(file, data);
  return { workspaceId, wasArchived, wasPinned };
}
async function restoreWorkspaceRegistration(ctx, dshHome, meta) {
  const domain = ctx.storageDomain?.get("workspace");
  if (domain?.global && typeof domain.table === "function") {
    const g2 = domain.global.get() || {};
    const archived = Array.isArray(g2.archivedSessionIds) ? g2.archivedSessionIds : [];
    const pinned = Array.isArray(g2.pinnedSessionIds) ? g2.pinnedSessionIds : [];
    const nextArchived = meta.wasArchived && !archived.includes(meta.sessionId) ? [...archived, meta.sessionId] : archived;
    const nextPinned = meta.wasPinned && !pinned.includes(meta.sessionId) ? [...pinned, meta.sessionId] : pinned;
    if (nextArchived !== archived || nextPinned !== pinned) {
      await domain.global.set({ ...g2, archivedSessionIds: nextArchived, pinnedSessionIds: nextPinned });
    }
    if (meta.workspaceId) {
      const table = domain.table("workspaces");
      const rec2 = table.entries().find(([id]) => id === meta.workspaceId)?.[1];
      if (rec2 && Array.isArray(rec2.sessionIds) && !rec2.sessionIds.includes(meta.sessionId)) {
        await table.update(meta.workspaceId, (cur) => ({
          ...cur,
          sessionIds: [meta.sessionId, ...cur.sessionIds || []]
        }));
      }
    }
    return;
  }
  const file = join(dshHome, "storages", "workspace.json");
  const data = await readJson(file);
  if (!data) return;
  const g = data.global || {};
  if (meta.wasArchived && !g.archivedSessionIds?.includes(meta.sessionId)) {
    g.archivedSessionIds = [...g.archivedSessionIds || [], meta.sessionId];
  }
  if (meta.wasPinned && !g.pinnedSessionIds?.includes(meta.sessionId)) {
    g.pinnedSessionIds = [...g.pinnedSessionIds || [], meta.sessionId];
  }
  data.global = g;
  const rec = data.tables?.workspaces?.[meta.workspaceId || ""];
  if (rec && !rec.sessionIds.includes(meta.sessionId)) {
    rec.sessionIds.unshift(meta.sessionId);
  }
  await writeJsonAtomic(file, data);
}
async function stopSessionActivity(ctx, sessionId) {
  try {
    if (ctx.workspaceRegistry?.archiveSession) {
      await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
      return;
    }
    if (ctx.parallel) await ctx.parallel("workspace/session-stop", { sessionId });
  } catch (error) {
    ctx.logger?.warn?.(`session-delete: stop activity failed for ${sessionId}: ${String(error)}`);
  }
}
async function moveToTrash(from, trashItemDir) {
  await mkdir(dirname(trashItemDir), { recursive: true });
  try {
    await rename(from, trashItemDir);
  } catch {
    await copyFile(from, trashItemDir);
    await rm(from, { recursive: true, force: true });
  }
}
function trashStamp() {
  const d = /* @__PURE__ */ new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
async function collectArtifacts(dshHome, sessionId, cwd) {
  const dirs = await findSessionDirs(dshHome, sessionId, cwd);
  const cache = projCachePath(dshHome, sessionId);
  const items = [];
  const files = [];
  for (const dir of dirs) {
    if (!within(join(dshHome, "sessions"), dir)) continue;
    const st = await lstat(dir).catch(() => null);
    if (!st?.isDirectory()) continue;
    items.push({ kind: "sessionDir", from: dir, storedName: basename(dir) });
    files.push(dir);
  }
  if (within(join(dshHome, "storages", "session_projcache", "sessions"), cache) && await exists(cache)) {
    items.push({ kind: "projcache", from: cache, storedName: basename(cache) });
    files.push(cache);
  }
  return { items, files };
}
async function deleteSession(ctx, options, dshHome = DSH_HOME, trashDir = TRASH_DIR) {
  const { sessionId } = options;
  if (!validSessionId(sessionId)) {
    return { ok: false, sessionId: String(sessionId), files: [], error: "\u4F1A\u8BDD ID \u683C\u5F0F\u4E0D\u5408\u6CD5" };
  }
  const permanent = options.permanent === true || loadConfig().permanentDelete;
  const logger = ctx.logger;
  let cwd = options.cwd;
  let knownInQuery = options.knownInQuery === true;
  if ((!cwd || !knownInQuery) && ctx.sessionQuery?.listSessions) {
    try {
      const records = await ctx.sessionQuery.listSessions();
      const match = records.find((r) => r?.header?.id === sessionId);
      if (match) {
        knownInQuery = true;
        cwd = cwd || match?.header?.cwd;
      }
    } catch (e) {
      logger?.warn?.(`session-delete: listSessions failed: ${String(e)}`);
    }
  }
  const pre = await collectArtifacts(dshHome, sessionId, cwd);
  const preReg = await readWorkspaceRegistration(dshHome, sessionId);
  const known = knownInQuery || pre.items.length > 0 || preReg.workspaceId !== void 0 || preReg.wasArchived || preReg.wasPinned;
  if (!known) {
    ctx.emit?.("api-session/removed", sessionId);
    logger?.info?.(`session-delete: cleared stale session row ${sessionId} (no local artifacts or registry)`);
    return { ok: true, sessionId, files: [], stale: true };
  }
  await stopSessionActivity(ctx, sessionId);
  await new Promise((r) => setTimeout(r, 350));
  const reg = await removeFromWorkspaceRegistry(ctx, dshHome, sessionId);
  const { items, files } = await collectArtifacts(dshHome, sessionId, cwd);
  let movedToTrash;
  if (items.length > 0 && !permanent) {
    movedToTrash = join(trashDir, `${trashStamp()}-${sessionId}`);
    await mkdir(movedToTrash, { recursive: true });
    const meta = {
      sessionId,
      title: options.title || "",
      deletedAt: (/* @__PURE__ */ new Date()).toISOString(),
      cwd,
      workspaceId: reg.workspaceId,
      wasArchived: reg.wasArchived,
      wasPinned: reg.wasPinned,
      items: items.map((it) => ({ kind: it.kind, from: it.from, storedName: it.storedName }))
    };
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const sub = it.kind === "sessionDir" ? `session-${i}` : "projcache.json";
      await moveToTrash(it.from, join(movedToTrash, sub));
      meta.items[i].storedName = sub;
    }
    await writeJsonAtomic(join(movedToTrash, "meta.json"), meta);
  } else if (permanent) {
    for (const p of files) {
      await rm(p, { recursive: true, force: true });
    }
  }
  ctx.emit?.("api-session/removed", sessionId);
  logger?.info?.(
    `session-delete: deleted ${sessionId} (${permanent ? "purge" : "trash"}, ${files.length} artifacts${knownInQuery && files.length === 0 ? ", index-only session" : ""})`
  );
  return { ok: true, sessionId, movedToTrash, permanent, workspaceId: reg.workspaceId, files };
}
async function listTrash(trashDir = TRASH_DIR) {
  let names = [];
  try {
    names = await readdir(trashDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name2 of names.sort().reverse()) {
    const meta = await readJson(join(trashDir, name2, "meta.json"));
    if (!meta?.sessionId) continue;
    out.push({ ...meta, id: name2, exists: true });
  }
  return out;
}
async function restoreFromTrash(ctx, id, dshHome = DSH_HOME, trashDir = TRASH_DIR) {
  if (!/^[A-Za-z0-9._-]{8,160}$/.test(id) || id.includes("..")) return { ok: false, error: "\u65E0\u6548\u7684\u56DE\u6536\u7AD9\u6761\u76EE" };
  const entryDir = join(trashDir, id);
  if (!within(trashDir, entryDir)) return { ok: false, error: "\u65E0\u6548\u7684\u56DE\u6536\u7AD9\u6761\u76EE" };
  const meta = await readJson(join(entryDir, "meta.json"));
  if (!meta || !validSessionId(meta.sessionId)) return { ok: false, error: "\u56DE\u6536\u7AD9\u6761\u76EE\u5143\u6570\u636E\u635F\u574F" };
  for (const item of meta.items || []) {
    const stored = join(entryDir, item.storedName);
    if (!within(entryDir, stored) || !within(dshHome, item.from)) continue;
    if (!await exists(stored)) continue;
    await mkdir(dirname(item.from), { recursive: true });
    await moveToTrash(stored, item.from);
  }
  await restoreWorkspaceRegistration(ctx, dshHome, meta);
  await rm(entryDir, { recursive: true, force: true });
  return { ok: true };
}
async function purgeTrash(trashDir = TRASH_DIR) {
  let names = [];
  try {
    names = await readdir(trashDir);
  } catch {
    return { ok: true, count: 0 };
  }
  let count = 0;
  for (const name2 of names) {
    const dir = join(trashDir, name2);
    if (!within(trashDir, dir)) continue;
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) continue;
    await rm(dir, { recursive: true, force: true });
    count++;
  }
  return { ok: true, count };
}
async function readSessionTitle(dshHome, sessionId) {
  const cache = await readJson(projCachePath(dshHome, sessionId));
  const rows = cache?.record?.rows;
  let title = "";
  for (const key of ["title", "titleSnapshot", "titleInput"]) {
    const val = rows?.[key]?.val;
    if (typeof val === "string" && val.trim()) {
      title = val.trim().slice(0, 200);
      break;
    }
  }
  const meta = rows?.sessionListMetadata?.val;
  return {
    title,
    updatedAt: typeof meta?.lastPromptAt === "number" ? meta.lastPromptAt : void 0,
    blank: meta?.blank === true
  };
}
async function listSessions(ctx, dshHome = DSH_HOME) {
  const ws = await readJson(join(dshHome, "storages", "workspace.json")) || {};
  const g = ws.global || {};
  const archived = new Set(Array.isArray(g.archivedSessionIds) ? g.archivedSessionIds : []);
  const pinned = new Set(Array.isArray(g.pinnedSessionIds) ? g.pinnedSessionIds : []);
  const workspaceOf = /* @__PURE__ */ new Map();
  for (const [id, rec] of Object.entries(ws.tables?.workspaces || {})) {
    for (const sid of Array.isArray(rec?.sessionIds) ? rec.sessionIds : []) {
      if (typeof sid === "string") workspaceOf.set(sid, id);
    }
  }
  const byId = /* @__PURE__ */ new Map();
  if (ctx.sessionQuery?.listSessions) {
    try {
      const records = await ctx.sessionQuery.listSessions();
      for (const { header } of records) {
        const id = header?.id;
        if (!validSessionId(id)) continue;
        if (header.origin === "subagent" || header.origin === "side") continue;
        const cached = await readSessionTitle(dshHome, id);
        const createdAt = typeof header.createdAt === "number" ? header.createdAt : void 0;
        byId.set(id, {
          sessionId: id,
          title: cached.title || id,
          cwd: typeof header.cwd === "string" ? header.cwd : void 0,
          createdAt,
          updatedAt: cached.updatedAt !== void 0 ? Math.max(createdAt || 0, cached.updatedAt) : createdAt,
          archived: archived.has(id),
          pinned: pinned.has(id),
          workspaceId: workspaceOf.get(id),
          origin: header.origin,
          blank: cached.blank
        });
      }
    } catch (e) {
      ctx.logger?.warn?.(`session-delete: listSessions failed: ${String(e)}`);
    }
  }
  const root = join(dshHome, "sessions");
  try {
    for (const p of await readdir(root, { withFileTypes: true })) {
      if (!p.isDirectory()) continue;
      let entries = [];
      try {
        entries = (await readdir(join(root, p.name), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
      } catch {
        continue;
      }
      for (const name2 of entries) {
        const raw = name2.startsWith("~") ? decodeSegment(name2) : name2;
        if (!validSessionId(raw) || byId.has(raw)) continue;
        const cached = await readSessionTitle(dshHome, raw);
        byId.set(raw, {
          sessionId: raw,
          title: cached.title || raw,
          archived: archived.has(raw),
          pinned: pinned.has(raw),
          workspaceId: workspaceOf.get(raw),
          updatedAt: cached.updatedAt,
          blank: cached.blank
        });
      }
    }
  } catch {
  }
  return [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
async function deleteSessionsBatch(ctx, options, dshHome = DSH_HOME, trashDir = TRASH_DIR) {
  const seen = /* @__PURE__ */ new Set();
  const items = (Array.isArray(options.items) ? options.items : []).filter((it) => {
    if (!it || !validSessionId(it.sessionId) || seen.has(it.sessionId)) return false;
    seen.add(it.sessionId);
    return true;
  });
  const knownIds = /* @__PURE__ */ new Set();
  if (ctx.sessionQuery?.listSessions) {
    try {
      const records = await ctx.sessionQuery.listSessions();
      for (const r of records) {
        const id = r?.header?.id;
        if (validSessionId(id)) knownIds.add(id);
      }
    } catch (e) {
      ctx.logger?.warn?.(`session-delete: batch listSessions failed: ${String(e)}`);
    }
  }
  const deleted = [];
  const errors = [];
  for (const it of items) {
    const result = await deleteSession(ctx, {
      sessionId: it.sessionId,
      title: it.title,
      cwd: it.cwd,
      permanent: options.permanent,
      knownInQuery: knownIds.has(it.sessionId)
    }, dshHome, trashDir);
    if (result.ok) deleted.push(result);
    else errors.push({ sessionId: it.sessionId, error: result.error || "\u5220\u9664\u5931\u8D25" });
  }
  return {
    ok: deleted.length > 0,
    total: items.length,
    succeeded: deleted.length,
    failed: errors.length,
    deleted,
    errors
  };
}
async function getOverview(dshHome = DSH_HOME, trashDir = TRASH_DIR) {
  const trash = await listTrash(trashDir);
  return {
    config: loadConfig(),
    trash,
    paths: {
      sessions: join(dshHome, "sessions"),
      trash: trashDir
    }
  };
}

// src/routes.ts
var API = {
  overview: "/dsh-session-delete/api/overview",
  sessions: "/dsh-session-delete/api/sessions",
  delete: "/dsh-session-delete/api/delete",
  deleteBatch: "/dsh-session-delete/api/delete-batch",
  config: "/dsh-session-delete/api/config",
  restore: "/dsh-session-delete/api/trash/restore",
  emptyTrash: "/dsh-session-delete/api/trash/empty"
};
function sameOrigin(req) {
  const h = req.headers;
  if (String(h["sec-fetch-site"] || "") === "cross-site") return false;
  const origin = String(h.origin || "");
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.protocol === "dsh-app:" || u.protocol === "app:" || u.protocol === "file:") return true;
    const host = String(h.host || "");
    if (host && u.host === host) return true;
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}
function sendJson(res, code, body) {
  try {
    res.writeHead(code, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    res.end(JSON.stringify(body));
  } catch {
  }
}
function readJson2(req, maxBytes = 16384) {
  return new Promise((resolve2) => {
    let body = "";
    let tooBig = false;
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > maxBytes) {
        tooBig = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (tooBig) return resolve2(null);
      try {
        const parsed = JSON.parse(body || "{}");
        resolve2(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null);
      } catch {
        resolve2(null);
      }
    });
    req.on("error", () => resolve2(null));
  });
}
function buildRoutes(ctx, log) {
  const guard = (fn) => async (req, res) => {
    try {
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: "\u62D2\u7EDD\u8DE8\u7AD9\u8BF7\u6C42" });
      await fn(req, res);
    } catch (e) {
      const detail = String(e?.stack || e?.message || e).slice(0, 1e3);
      log("api error:", req.method, req.url, detail);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "\u5220\u9664\u64CD\u4F5C\u5931\u8D25\uFF1A" + String(e?.message || e).slice(0, 160) });
      else res.end();
    }
  };
  const postJson = async (req, res) => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "\u53EA\u63A5\u53D7 POST \u8BF7\u6C42" });
      return null;
    }
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (!ct.includes("application/json")) {
      sendJson(res, 415, { ok: false, error: "Content-Type \u5FC5\u987B\u4E3A application/json" });
      return null;
    }
    const body = await readJson2(req);
    if (body === null) sendJson(res, 400, { ok: false, error: "\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5\u7684 JSON \u6216\u8FC7\u5927" });
    return body;
  };
  const overview = async () => {
    const data = await getOverview();
    return { ...data, paths: { sessions: "~/.dsh/sessions", trash: "~/.dsh/session-delete-trash" } };
  };
  return {
    [API.overview]: guard(async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { ok: false, error: "\u53EA\u63A5\u53D7 GET \u8BF7\u6C42" });
      }
      sendJson(res, 200, { ok: true, ...await overview() });
    }),
    [API.sessions]: guard(async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { ok: false, error: "\u53EA\u63A5\u53D7 GET \u8BF7\u6C42" });
      }
      const sessions = await listSessions(ctx);
      sendJson(res, 200, { ok: true, sessions, config: loadConfig() });
    }),
    [API.delete]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const { sessionId, title, permanent } = body;
      if (!validSessionId(sessionId)) {
        return sendJson(res, 400, { ok: false, error: "\u4F1A\u8BDD ID \u4E0D\u5408\u6CD5" });
      }
      if (title !== void 0 && typeof title !== "string") {
        return sendJson(res, 400, { ok: false, error: "\u4F1A\u8BDD\u6807\u9898\u4E0D\u5408\u6CD5" });
      }
      const result = await deleteSession(ctx, {
        sessionId,
        title: typeof title === "string" ? title.slice(0, 200) : void 0,
        permanent: permanent === true
      });
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || "\u5220\u9664\u5931\u8D25" });
      sendJson(res, 200, { ok: true, result, overview: await overview() });
    }),
    [API.deleteBatch]: guard(async (req, res) => {
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "\u53EA\u63A5\u53D7 POST \u8BF7\u6C42" });
      }
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      if (!ct.includes("application/json")) {
        return sendJson(res, 415, { ok: false, error: "Content-Type \u5FC5\u987B\u4E3A application/json" });
      }
      const body = await readJson2(req, 128 * 1024);
      if (body === null) return sendJson(res, 400, { ok: false, error: "\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5\u7684 JSON \u6216\u8FC7\u5927" });
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return sendJson(res, 400, { ok: false, error: "\u8BF7\u5148\u9009\u62E9\u8981\u5220\u9664\u7684\u4F1A\u8BDD" });
      }
      if (body.items.length > 200) {
        return sendJson(res, 400, { ok: false, error: "\u5355\u6B21\u6700\u591A\u5220\u9664 200 \u4E2A\u4F1A\u8BDD\uFF0C\u8BF7\u5206\u6279\u64CD\u4F5C" });
      }
      for (const raw of body.items) {
        if (!raw || typeof raw !== "object" || !validSessionId(raw.sessionId)) {
          return sendJson(res, 400, { ok: false, error: "\u4F1A\u8BDD ID \u4E0D\u5408\u6CD5" });
        }
      }
      const items = body.items.map((it) => ({
        sessionId: it.sessionId,
        title: typeof it.title === "string" ? it.title.slice(0, 200) : void 0,
        cwd: typeof it.cwd === "string" ? it.cwd.slice(0, 1e3) : void 0
      }));
      const result = await deleteSessionsBatch(ctx, { items, permanent: body.permanent === true });
      sendJson(res, 200, { ok: true, result, overview: await overview() });
    }),
    [API.config]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      if (body.permanentDelete !== void 0 && typeof body.permanentDelete !== "boolean") {
        return sendJson(res, 400, { ok: false, error: "permanentDelete \u5FC5\u987B\u4E3A\u5E03\u5C14\u503C" });
      }
      const config = await saveConfig({ permanentDelete: body.permanentDelete });
      sendJson(res, 200, { ok: true, config });
    }),
    [API.restore]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const id = body.id;
      if (typeof id !== "string" || !/^[A-Za-z0-9._-]{8,160}$/.test(id) || id.includes("..")) {
        return sendJson(res, 400, { ok: false, error: "\u56DE\u6536\u7AD9\u6761\u76EE ID \u4E0D\u5408\u6CD5" });
      }
      const result = await restoreFromTrash(ctx, id);
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || "\u8FD8\u539F\u5931\u8D25" });
      sendJson(res, 200, { ok: true, overview: await overview() });
    }),
    [API.emptyTrash]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const result = await purgeTrash();
      sendJson(res, 200, { ok: true, count: result.count, overview: await overview() });
    })
  };
}

// src/index.ts
var name = "dsh-session-delete";
var DSH_COMPAT_VERSION = "0.3.0-rc.2";
var LOG_PATH = join2(DSH_HOME, "session-delete", "plugin.log");
function apply(ctx, pluginConfig) {
  const log = (...args) => {
    const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] [session-delete] ${args.map((a) => String(a)).join(" ")}
`;
    try {
      mkdirSync(dirname2(LOG_PATH), { recursive: true });
      try {
        if (statSync(LOG_PATH).size > 256 * 1024) truncateSync(LOG_PATH, 0);
      } catch {
      }
      appendFileSync(LOG_PATH, line, "utf8");
    } catch {
    }
    try {
      ctx.logger?.info?.("[session-delete]", ...args);
    } catch {
    }
  };
  const services = {};
  ctx.inject(["sessionQuery", "workspaceRegistry", "storageDomain"], (scope) => {
    services.sessionQuery = scope.sessionQuery;
    services.workspaceRegistry = scope.workspaceRegistry;
    services.storageDomain = scope.storageDomain;
    scope.effect(() => () => {
      delete services.sessionQuery;
      delete services.workspaceRegistry;
      delete services.storageDomain;
    });
  });
  ctx.inject(["webServer"], (scope) => {
    const webServer = scope?.webServer ?? scope?.get?.("webServer");
    if (!webServer?.register) {
      log("webServer unavailable, API routes skipped");
      return;
    }
    const hostCtx = {
      emit: (event, ...args) => ctx.emit(event, ...args),
      parallel: (event, payload) => ctx.parallel(event, payload),
      get sessionQuery() {
        return services.sessionQuery;
      },
      get workspaceRegistry() {
        return services.workspaceRegistry;
      },
      get storageDomain() {
        return services.storageDomain;
      },
      logger: ctx.logger
    };
    const routes = buildRoutes(hostCtx, log);
    for (const [path, handler] of Object.entries(routes)) {
      scope.effect(() => webServer.register({ kind: "exact", path, handler }), `session-delete: ${path}`);
    }
    log(`apply v${DSH_COMPAT_VERSION}, ${Object.keys(routes).length} local routes registered`);
  });
}
export {
  apply,
  name
};
