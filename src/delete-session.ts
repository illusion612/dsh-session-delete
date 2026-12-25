/**
 * 会话删除核心逻辑（宿主半）
 *
 * DSH 0.3.x 没有官方 deleteSession API：归档只是在
 * ~/.dsh/storages/workspace.json 的 global.archivedSessionIds 中记一个 id，
 * 日志与工作区登记都还在。真正的删除必须同时处理：
 *   1) 停止运行中的任务并封住后续模型步骤（复用归档准入事件）
 *   2) 清掉 workspace.json 的 archivedSessionIds / pinnedSessionIds / 各 workspace.sessionIds
 *   3) 移走 ~/.dsh/sessions/<project>/<session-id>/ 与投影缓存
 *   4) 通知前端 api-session/removed 立即刷新会话列表
 *
 * 默认把文件移入 $DSH_HOME/session-delete-trash（可还原），避免误删不可逆。
 */
import { chmodSync, readFileSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

export const DSH_HOME = resolve(process.env.DSH_HOME || join(homedir(), ".dsh"));
export const TRASH_DIR = join(DSH_HOME, "session-delete-trash");
export const CONFIG_PATH = join(DSH_HOME, "session-delete", "config.json");

export interface PluginConfig {
  /** 为 true 时直接删除文件而不进回收站 */
  permanentDelete: boolean;
}

export interface TrashEntryMeta {
  sessionId: string;
  title: string;
  deletedAt: string;
  cwd?: string;
  workspaceId?: string;
  wasArchived: boolean;
  wasPinned: boolean;
  items: Array<{ kind: "sessionDir" | "projcache"; from: string; storedName: string }>;
}

export interface DeleteResult {
  ok: boolean;
  sessionId: string;
  movedToTrash?: string;
  permanent?: boolean;
  workspaceId?: string;
  files: string[];
  /** 仅清除了前端残留会话行（无本地文件、无工作区登记、无索引记录） */
  stale?: boolean;
  error?: string;
}

/** 只接受 DSH 生成的 session-<uuid> 形态，杜绝路径穿越。 */
export function validSessionId(id: unknown): id is string {
  return typeof id === "string" && /^session-[A-Za-z0-9._-]{8,128}$/.test(id) && !id.includes("..");
}

/** 与 dsh-session-persistence-sqlite/src/paths.ts 保持一致的路径段编码。 */
export function encodeSegment(raw: string): string {
  if (raw.length === 0) throw new Error("cannot encode an empty path segment");
  if (raw === ".") return "~002E";
  if (raw === "..") return "~002E~002E";
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    out += ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)
      ? ch
      : "~" + code.toString(16).toUpperCase().padStart(4, "0");
  }
  return out;
}

/** encodeSegment 的逆变换，用于扫描磁盘兜底时还原目录名。 */
export function decodeSegment(raw: string): string {
  return raw.replace(/~([0-9A-Fa-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** 与 dsh-session-persistence-sqlite/src/paths.ts 保持一致的项目目录键。 */
export function projectKey(cwd: string): string {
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

/** 判断 target 是否严格位于 root 内（不做 realpath 跟随，防止符号链接外泄）。 */
export function within(root: string, target: string): boolean {
  const r = resolve(root);
  const t = resolve(target);
  return t === r || t.startsWith(r + sep);
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function readJson<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(p, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(p: string, value: unknown): Promise<void> {
  await mkdir(dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  await rename(tmp, p);
}

export function loadConfig(): PluginConfig {
  try {
    const v = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    return { permanentDelete: Boolean(v && typeof v === "object" && v.permanentDelete === true) };
  } catch {
    return { permanentDelete: false };
  }
}

export async function saveConfig(patch: Partial<PluginConfig>): Promise<PluginConfig> {
  const next: PluginConfig = {
    permanentDelete: typeof patch.permanentDelete === "boolean"
      ? patch.permanentDelete
      : loadConfig().permanentDelete,
  };
  await writeJsonAtomic(CONFIG_PATH, next);
  try { chmodSync(CONFIG_PATH, 0o600); } catch { /* Windows 尽力而为 */ }
  return next;
}

/** 列出会话日志的实际位置：优先使用 header.cwd，再扫描 sessions 根目录兜底。 */
export async function findSessionDirs(dshHome: string, sessionId: string, cwd?: string): Promise<string[]> {
  const root = join(dshHome, "sessions");
  const found = new Set<string>();
  if (cwd) {
    const exact = join(root, projectKey(cwd), encodeSegment(sessionId));
    if (within(root, exact) && await exists(exact)) found.add(exact);
  }
  let projects: string[] = [];
  try {
    projects = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [...found];
  }
  for (const project of projects) {
    const dir = join(root, project, encodeSegment(sessionId));
    if (within(root, dir) && await exists(dir)) found.add(dir);
    // 兼容旧目录名未编码的情况
    const literal = join(root, project, sessionId);
    if (within(root, literal) && await exists(literal)) found.add(literal);
  }
  return [...found];
}

export function projCachePath(dshHome: string, sessionId: string): string {
  return join(dshHome, "storages", "session_projcache", "sessions", sessionId + ".json");
}

export interface WorkspaceDomainLike {
  global?: { get(): any; set(v: any): Promise<void> };
  table(name: string): {
    entries(): IterableIterator<[string, any]>;
    update(key: string, fn: (cur: any) => any): Promise<any>;
  };
}

export interface HostContextLike {
  emit?(event: string, ...args: any[]): void;
  parallel?(event: string, payload?: any): Promise<any>;
  workspaceRegistry?: { archiveSession?(id: string, opts: any): Promise<void> };
  storageDomain?: { get(name: string): WorkspaceDomainLike | undefined };
  sessionQuery?: { listSessions(signal?: AbortSignal): Promise<Array<{ header: any }>> };
  logger?: { info?(...a: any[]): void; warn?(...a: any[]): void };
}

/** 只读检查工作区登记中是否存在该会话（不产生任何写入副作用）。 */
export async function readWorkspaceRegistration(
  dshHome: string,
  sessionId: string,
): Promise<{ workspaceId?: string; wasArchived: boolean; wasPinned: boolean }> {
  const data = await readJson<any>(join(dshHome, "storages", "workspace.json"));
  if (!data) return { wasArchived: false, wasPinned: false };
  const g = data.global || {};
  const wasArchived = Array.isArray(g.archivedSessionIds) && g.archivedSessionIds.includes(sessionId);
  const wasPinned = Array.isArray(g.pinnedSessionIds) && g.pinnedSessionIds.includes(sessionId);
  let workspaceId: string | undefined;
  for (const [id, rec] of Object.entries<any>(data.tables?.workspaces || {})) {
    if (Array.isArray(rec?.sessionIds) && rec.sessionIds.includes(sessionId)) {
      workspaceId = id;
      break;
    }
  }
  return { workspaceId, wasArchived, wasPinned };
}

/**
 * 从工作区登记中摘除该会话：全局 archived/pinned 集合 + 每个 workspace 的 sessionIds。
 * 优先使用 DSH storageDomain（会 emit domain/changed → 前端工作区订阅实时更新），
 * 否则退化为直接原子改写 workspace.json。
 */
export async function removeFromWorkspaceRegistry(
  ctx: HostContextLike,
  dshHome: string,
  sessionId: string,
): Promise<{ workspaceId?: string; wasArchived: boolean; wasPinned: boolean }> {
  const domain = ctx.storageDomain?.get("workspace");
  if (domain?.global && typeof domain.table === "function") {
    const g = domain.global.get() || {};
    const wasArchived = Array.isArray(g.archivedSessionIds) && g.archivedSessionIds.includes(sessionId);
    const wasPinned = Array.isArray(g.pinnedSessionIds) && g.pinnedSessionIds.includes(sessionId);
    if (wasArchived || wasPinned) {
      await domain.global.set({
        ...g,
        archivedSessionIds: Array.isArray(g.archivedSessionIds)
          ? g.archivedSessionIds.filter((x: string) => x !== sessionId)
          : [],
        pinnedSessionIds: Array.isArray(g.pinnedSessionIds)
          ? g.pinnedSessionIds.filter((x: string) => x !== sessionId)
          : [],
      });
    }
    let workspaceId: string | undefined;
    const table = domain.table("workspaces");
    for (const [id, rec] of [...table.entries()]) {
      if (Array.isArray(rec?.sessionIds) && rec.sessionIds.includes(sessionId)) {
        await table.update(id, (cur: any) => ({
          ...cur,
          sessionIds: (cur.sessionIds || []).filter((x: string) => x !== sessionId),
        }));
        workspaceId = id;
      }
    }
    return { workspaceId, wasArchived, wasPinned };
  }

  // 退化路径：直接更新 workspace.json
  const file = join(dshHome, "storages", "workspace.json");
  const data = await readJson<any>(file);
  if (!data) return { wasArchived: false, wasPinned: false };
  const global = data.global || {};
  const wasArchived = Array.isArray(global.archivedSessionIds) && global.archivedSessionIds.includes(sessionId);
  const wasPinned = Array.isArray(global.pinnedSessionIds) && global.pinnedSessionIds.includes(sessionId);
  if (wasArchived) global.archivedSessionIds = global.archivedSessionIds.filter((x: string) => x !== sessionId);
  if (wasPinned) global.pinnedSessionIds = global.pinnedSessionIds.filter((x: string) => x !== sessionId);
  data.global = global;
  let workspaceId: string | undefined;
  const tables = data.tables || {};
  for (const [id, rec] of Object.entries<any>(tables.workspaces || {})) {
    if (Array.isArray(rec.sessionIds) && rec.sessionIds.includes(sessionId)) {
      rec.sessionIds = rec.sessionIds.filter((x: string) => x !== sessionId);
      workspaceId = id;
    }
  }
  await writeJsonAtomic(file, data);
  return { workspaceId, wasArchived, wasPinned };
}

/** 把会话重新登记回指定 workspace（还原回收站时使用）。 */
export async function restoreWorkspaceRegistration(
  ctx: HostContextLike,
  dshHome: string,
  meta: TrashEntryMeta,
): Promise<void> {
  const domain = ctx.storageDomain?.get("workspace");
  if (domain?.global && typeof domain.table === "function") {
    const g = domain.global.get() || {};
    const archived = Array.isArray(g.archivedSessionIds) ? g.archivedSessionIds : [];
    const pinned = Array.isArray(g.pinnedSessionIds) ? g.pinnedSessionIds : [];
    const nextArchived = meta.wasArchived && !archived.includes(meta.sessionId)
      ? [...archived, meta.sessionId]
      : archived;
    const nextPinned = meta.wasPinned && !pinned.includes(meta.sessionId)
      ? [...pinned, meta.sessionId]
      : pinned;
    if (nextArchived !== archived || nextPinned !== pinned) {
      await domain.global.set({ ...g, archivedSessionIds: nextArchived, pinnedSessionIds: nextPinned });
    }
    if (meta.workspaceId) {
      const table = domain.table("workspaces");
      const rec = table.entries().find(([id]) => id === meta.workspaceId)?.[1];
      if (rec && Array.isArray(rec.sessionIds) && !rec.sessionIds.includes(meta.sessionId)) {
        await table.update(meta.workspaceId, (cur: any) => ({
          ...cur,
          sessionIds: [meta.sessionId, ...(cur.sessionIds || [])],
        }));
      }
    }
    return;
  }
  const file = join(dshHome, "storages", "workspace.json");
  const data = await readJson<any>(file);
  if (!data) return;
  const g = data.global || {};
  if (meta.wasArchived && !g.archivedSessionIds?.includes(meta.sessionId)) {
    g.archivedSessionIds = [...(g.archivedSessionIds || []), meta.sessionId];
  }
  if (meta.wasPinned && !g.pinnedSessionIds?.includes(meta.sessionId)) {
    g.pinnedSessionIds = [...(g.pinnedSessionIds || []), meta.sessionId];
  }
  data.global = g;
  const rec = data.tables?.workspaces?.[meta.workspaceId || ""];
  if (rec && !rec.sessionIds.includes(meta.sessionId)) {
    rec.sessionIds.unshift(meta.sessionId);
  }
  await writeJsonAtomic(file, data);
}

/** 停止运行中的 turn / job / subagent / schedule，并封住后续模型步骤。 */
export async function stopSessionActivity(ctx: HostContextLike, sessionId: string): Promise<void> {
  try {
    if (ctx.workspaceRegistry?.archiveSession) {
      // 官方归档入口：先落 archivedSessionIds（激活 agent/pre-step gate），
      // 再由 workspace/session-stop 停止所有活动，最后触发 workspace/session-archived。
      await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
      return;
    }
    if (ctx.parallel) await ctx.parallel("workspace/session-stop", { sessionId });
  } catch (error) {
    ctx.logger?.warn?.(`session-delete: stop activity failed for ${sessionId}: ${String(error)}`);
  }
}

async function moveToTrash(from: string, trashItemDir: string): Promise<void> {
  await mkdir(dirname(trashItemDir), { recursive: true });
  try {
    await rename(from, trashItemDir);
  } catch {
    // 跨卷移动时 rename 会失败，退化为复制后删除
    await copyFile(from, trashItemDir);
    await rm(from, { recursive: true, force: true });
  }
}

export function trashStamp(): string {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface DeleteOptions {
  sessionId: string;
  title?: string;
  permanent?: boolean;
  cwd?: string;
  /** 调用方已确认该 ID 存在于 DSH 的 sessionQuery 会话索引中（批量删除时复用一次查询）。 */
  knownInQuery?: boolean;
}

async function collectArtifacts(dshHome: string, sessionId: string, cwd?: string) {
  const dirs = await findSessionDirs(dshHome, sessionId, cwd);
  const cache = projCachePath(dshHome, sessionId);
  const items: TrashEntryMeta["items"] = [];
  const files: string[] = [];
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

/** 完整删除流程；所有文件操作都限制在 DSH_HOME 内并校验 sessionId。 */
export async function deleteSession(
  ctx: HostContextLike,
  options: DeleteOptions,
  dshHome = DSH_HOME,
  trashDir = TRASH_DIR,
): Promise<DeleteResult> {
  const { sessionId } = options;
  if (!validSessionId(sessionId)) {
    return { ok: false, sessionId: String(sessionId), files: [], error: "会话 ID 格式不合法" };
  }
  const permanent = options.permanent === true || loadConfig().permanentDelete;
  const logger = ctx.logger;

  // 1) 从 sessionQuery 取权威 cwd，并确认 DSH 会话索引是否收录该会话
  //    （新建/内存中的会话可能尚未落盘，仅凭磁盘文件判断会误报「不存在」）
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

  // 2) 只读确认会话确实存在，避免对任意 ID 产生写入或误发 api-session/removed
  const pre = await collectArtifacts(dshHome, sessionId, cwd);
  const preReg = await readWorkspaceRegistration(dshHome, sessionId);
  const known = knownInQuery || pre.items.length > 0 || preReg.workspaceId !== undefined
    || preReg.wasArchived || preReg.wasPinned;
  if (!known) {
    // 没有任何本地实体与登记：只通知前端移除残留行，不调用 archiveSession（避免写入
    // archivedSessionIds），也不触碰任何文件，确保「只剩列表项」的幽灵会话也能清掉。
    ctx.emit?.("api-session/removed", sessionId);
    logger?.info?.(`session-delete: cleared stale session row ${sessionId} (no local artifacts or registry)`);
    return { ok: true, sessionId, files: [], stale: true };
  }

  // 3) 停止活动并封门
  await stopSessionActivity(ctx, sessionId);
  // 给取消中的 turn / 正在落盘的 append 一个短暂窗口，避免边删边写
  await new Promise((r) => setTimeout(r, 350));

  // 4) 清理工作区登记（拿到原始归属信息供还原），并重新收集最终文件集合
  const reg = await removeFromWorkspaceRegistry(ctx, dshHome, sessionId);
  const { items, files } = await collectArtifacts(dshHome, sessionId, cwd);

  // 5) 移入回收站或彻底删除
  let movedToTrash: string | undefined;
  if (items.length > 0 && !permanent) {
    movedToTrash = join(trashDir, `${trashStamp()}-${sessionId}`);
    await mkdir(movedToTrash, { recursive: true });
    const meta: TrashEntryMeta = {
      sessionId,
      title: options.title || "",
      deletedAt: new Date().toISOString(),
      cwd,
      workspaceId: reg.workspaceId,
      wasArchived: reg.wasArchived,
      wasPinned: reg.wasPinned,
      items: items.map((it) => ({ kind: it.kind, from: it.from, storedName: it.storedName })),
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

  // 6) 通知前端立即从列表移除（api-session/removed 在 remote-events 白名单中）
  ctx.emit?.("api-session/removed", sessionId);
  logger?.info?.(
    `session-delete: deleted ${sessionId} (${permanent ? "purge" : "trash"}, ${files.length} artifacts` +
    `${knownInQuery && files.length === 0 ? ", index-only session" : ""})`,
  );
  return { ok: true, sessionId, movedToTrash, permanent, workspaceId: reg.workspaceId, files };
}

export async function listTrash(trashDir = TRASH_DIR): Promise<Array<TrashEntryMeta & { id: string; exists: boolean }>> {
  let names: string[] = [];
  try { names = await readdir(trashDir); } catch { return []; }
  const out: Array<TrashEntryMeta & { id: string; exists: boolean }> = [];
  for (const name of names.sort().reverse()) {
    const meta = await readJson<TrashEntryMeta>(join(trashDir, name, "meta.json"));
    if (!meta?.sessionId) continue;
    out.push({ ...meta, id: name, exists: true });
  }
  return out;
}

export async function restoreFromTrash(
  ctx: HostContextLike,
  id: string,
  dshHome = DSH_HOME,
  trashDir = TRASH_DIR,
): Promise<{ ok: boolean; error?: string }> {
  if (!/^[A-Za-z0-9._-]{8,160}$/.test(id) || id.includes("..")) return { ok: false, error: "无效的回收站条目" };
  const entryDir = join(trashDir, id);
  if (!within(trashDir, entryDir)) return { ok: false, error: "无效的回收站条目" };
  const meta = await readJson<TrashEntryMeta>(join(entryDir, "meta.json"));
  if (!meta || !validSessionId(meta.sessionId)) return { ok: false, error: "回收站条目元数据损坏" };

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

export async function purgeTrash(trashDir = TRASH_DIR): Promise<{ ok: boolean; count: number }> {
  let names: string[] = [];
  try { names = await readdir(trashDir); } catch { return { ok: true, count: 0 }; }
  let count = 0;
  for (const name of names) {
    const dir = join(trashDir, name);
    if (!within(trashDir, dir)) continue;
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) continue;
    await rm(dir, { recursive: true, force: true });
    count++;
  }
  return { ok: true, count };
}

export interface SessionListItem {
  sessionId: string;
  title: string;
  cwd?: string;
  createdAt?: number;
  updatedAt?: number;
  archived: boolean;
  pinned: boolean;
  workspaceId?: string;
  origin?: string;
  blank?: boolean;
}

async function readSessionTitle(dshHome: string, sessionId: string): Promise<{ title: string; updatedAt?: number; blank?: boolean }> {
  const cache = await readJson<any>(projCachePath(dshHome, sessionId));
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
    updatedAt: typeof meta?.lastPromptAt === "number" ? meta.lastPromptAt : undefined,
    blank: meta?.blank === true,
  };
}

/** 列出可删除的会话（与侧边栏行一致，排除 subagent / side 内部会话）。 */
export async function listSessions(ctx: HostContextLike, dshHome = DSH_HOME): Promise<SessionListItem[]> {
  const ws = await readJson<any>(join(dshHome, "storages", "workspace.json")) || {};
  const g = ws.global || {};
  const archived = new Set<string>(Array.isArray(g.archivedSessionIds) ? g.archivedSessionIds : []);
  const pinned = new Set<string>(Array.isArray(g.pinnedSessionIds) ? g.pinnedSessionIds : []);
  const workspaceOf = new Map<string, string>();
  for (const [id, rec] of Object.entries<any>(ws.tables?.workspaces || {})) {
    for (const sid of Array.isArray(rec?.sessionIds) ? rec.sessionIds : []) {
      if (typeof sid === "string") workspaceOf.set(sid, id);
    }
  }
  const byId = new Map<string, SessionListItem>();

  if (ctx.sessionQuery?.listSessions) {
    try {
      const records = await ctx.sessionQuery.listSessions();
      for (const { header } of records) {
        const id = header?.id;
        if (!validSessionId(id)) continue;
        if (header.origin === "subagent" || header.origin === "side") continue;
        const cached = await readSessionTitle(dshHome, id);
        const createdAt = typeof header.createdAt === "number" ? header.createdAt : undefined;
        byId.set(id, {
          sessionId: id,
          title: cached.title || id,
          cwd: typeof header.cwd === "string" ? header.cwd : undefined,
          createdAt,
          updatedAt: cached.updatedAt !== undefined
            ? Math.max(createdAt || 0, cached.updatedAt)
            : createdAt,
          archived: archived.has(id),
          pinned: pinned.has(id),
          workspaceId: workspaceOf.get(id),
          origin: header.origin,
          blank: cached.blank,
        });
      }
    } catch (e) {
      ctx.logger?.warn?.(`session-delete: listSessions failed: ${String(e)}`);
    }
  }

  // 兜底：扫描磁盘上尚未被 sessionQuery 收录的旧日志目录
  const root = join(dshHome, "sessions");
  try {
    for (const p of await readdir(root, { withFileTypes: true })) {
      if (!p.isDirectory()) continue;
      let entries: string[] = [];
      try { entries = (await readdir(join(root, p.name), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); }
      catch { continue; }
      for (const name of entries) {
        const raw = name.startsWith("~") ? decodeSegment(name) : name;
        if (!validSessionId(raw) || byId.has(raw)) continue;
        const cached = await readSessionTitle(dshHome, raw);
        byId.set(raw, {
          sessionId: raw,
          title: cached.title || raw,
          archived: archived.has(raw),
          pinned: pinned.has(raw),
          workspaceId: workspaceOf.get(raw),
          updatedAt: cached.updatedAt,
          blank: cached.blank,
        });
      }
    }
  } catch { /* sessions 目录不存在 */ }

  return [...byId.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export interface BatchDeleteOptions {
  items: Array<{ sessionId: string; title?: string; cwd?: string }>;
  permanent?: boolean;
}

export interface BatchDeleteResult {
  ok: boolean;
  total: number;
  succeeded: number;
  failed: number;
  deleted: DeleteResult[];
  errors: Array<{ sessionId: string; error: string }>;
}

/** 顺序执行批量删除，逐条复用单删流程与回收站，避免并发写 workspace.json 竞态。 */
export async function deleteSessionsBatch(
  ctx: HostContextLike,
  options: BatchDeleteOptions,
  dshHome = DSH_HOME,
  trashDir = TRASH_DIR,
): Promise<BatchDeleteResult> {
  const seen = new Set<string>();
  const items = (Array.isArray(options.items) ? options.items : []).filter((it) => {
    if (!it || !validSessionId(it.sessionId) || seen.has(it.sessionId)) return false;
    seen.add(it.sessionId);
    return true;
  });
  const knownIds = new Set<string>();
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
  const deleted: DeleteResult[] = [];
  const errors: Array<{ sessionId: string; error: string }> = [];
  for (const it of items) {
    const result = await deleteSession(ctx, {
      sessionId: it.sessionId,
      title: it.title,
      cwd: it.cwd,
      permanent: options.permanent,
      knownInQuery: knownIds.has(it.sessionId),
    }, dshHome, trashDir);
    if (result.ok) deleted.push(result);
    else errors.push({ sessionId: it.sessionId, error: result.error || "删除失败" });
  }
  return {
    ok: deleted.length > 0,
    total: items.length,
    succeeded: deleted.length,
    failed: errors.length,
    deleted,
    errors,
  };
}

export async function getOverview(dshHome = DSH_HOME, trashDir = TRASH_DIR) {
  const trash = await listTrash(trashDir);
  return {
    config: loadConfig(),
    trash,
    paths: {
      sessions: join(dshHome, "sessions"),
      trash: trashDir,
    },
  };
}
