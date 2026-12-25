/**
 * 插件本地 HTTP API（DSH webServer 同源路由）
 *
 * 浏览器半只经相对路径 /dsh-session-delete/api/* 调用，不单独开端口。
 * 拒绝跨站请求、限制请求体大小、仅接受 JSON，避免本机接口被网页滥用。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  deleteSession,
  deleteSessionsBatch,
  getOverview,
  listSessions,
  loadConfig,
  purgeTrash,
  restoreFromTrash,
  saveConfig,
  validSessionId,
  type HostContextLike,
} from "./delete-session.ts";

export const API = {
  overview: "/dsh-session-delete/api/overview",
  sessions: "/dsh-session-delete/api/sessions",
  delete: "/dsh-session-delete/api/delete",
  deleteBatch: "/dsh-session-delete/api/delete-batch",
  config: "/dsh-session-delete/api/config",
  restore: "/dsh-session-delete/api/trash/restore",
  emptyTrash: "/dsh-session-delete/api/trash/empty",
} as const;

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

export function sameOrigin(req: IncomingMessage): boolean {
  const h = req.headers;
  if (String(h["sec-fetch-site"] || "") === "cross-site") return false;
  const origin = String(h.origin || "");
  if (!origin) return true; // 非浏览器调用（curl / 桌面壳）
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

export function sendJson(res: ServerResponse, code: number, body: unknown): void {
  try {
    res.writeHead(code, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(JSON.stringify(body));
  } catch {
    /* connection closed */
  }
}

export function readJson(req: IncomingMessage, maxBytes = 16_384): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let body = "";
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
      if (body.length > maxBytes) {
        tooBig = true;
        req.destroy();
      }
    });
    req.on("end", () => {
      if (tooBig) return resolve(null);
      try {
        const parsed = JSON.parse(body || "{}");
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

export function buildRoutes(ctx: HostContextLike, log: (...a: unknown[]) => void): Record<string, Handler> {
  const guard = (fn: Handler): Handler => async (req, res) => {
    try {
      if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: "拒绝跨站请求" });
      await fn(req, res);
    } catch (e) {
      const detail = String((e as Error)?.stack || (e as Error)?.message || e).slice(0, 1000);
      log("api error:", req.method, req.url, detail);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "删除操作失败：" + String((e as Error)?.message || e).slice(0, 160) });
      else res.end();
    }
  };
  const postJson = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "只接受 POST 请求" });
      return null;
    }
    const ct = String(req.headers["content-type"] || "").toLowerCase();
    if (!ct.includes("application/json")) {
      sendJson(res, 415, { ok: false, error: "Content-Type 必须为 application/json" });
      return null;
    }
    const body = await readJson(req);
    if (body === null) sendJson(res, 400, { ok: false, error: "请求体不是合法的 JSON 或过大" });
    return body;
  };
  const overview = async () => {
    const data = await getOverview();
    return { ...data, paths: { sessions: "~/.dsh/sessions", trash: "~/.dsh/session-delete-trash" } };
  };

  return {
    [API.overview]: guard(async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { ok: false, error: "只接受 GET 请求" });
      }
      sendJson(res, 200, { ok: true, ...await overview() });
    }),

    [API.sessions]: guard(async (req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return sendJson(res, 405, { ok: false, error: "只接受 GET 请求" });
      }
      const sessions = await listSessions(ctx);
      sendJson(res, 200, { ok: true, sessions, config: loadConfig() });
    }),

    [API.delete]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const { sessionId, title, permanent } = body;
      if (!validSessionId(sessionId)) {
        return sendJson(res, 400, { ok: false, error: "会话 ID 不合法" });
      }
      if (title !== undefined && typeof title !== "string") {
        return sendJson(res, 400, { ok: false, error: "会话标题不合法" });
      }
      const result = await deleteSession(ctx, {
        sessionId,
        title: typeof title === "string" ? title.slice(0, 200) : undefined,
        permanent: permanent === true,
      });
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || "删除失败" });
      sendJson(res, 200, { ok: true, result, overview: await overview() });
    }),

    [API.deleteBatch]: guard(async (req, res) => {
      if (req.method !== "POST") {
        return sendJson(res, 405, { ok: false, error: "只接受 POST 请求" });
      }
      const ct = String(req.headers["content-type"] || "").toLowerCase();
      if (!ct.includes("application/json")) {
        return sendJson(res, 415, { ok: false, error: "Content-Type 必须为 application/json" });
      }
      const body = await readJson(req, 128 * 1024);
      if (body === null) return sendJson(res, 400, { ok: false, error: "请求体不是合法的 JSON 或过大" });
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return sendJson(res, 400, { ok: false, error: "请先选择要删除的会话" });
      }
      if (body.items.length > 200) {
        return sendJson(res, 400, { ok: false, error: "单次最多删除 200 个会话，请分批操作" });
      }
      for (const raw of body.items) {
        if (!raw || typeof raw !== "object" || !validSessionId((raw as Record<string, unknown>).sessionId)) {
          return sendJson(res, 400, { ok: false, error: "会话 ID 不合法" });
        }
      }
      const items = (body.items as Array<Record<string, unknown>>).map((it) => ({
        sessionId: it.sessionId as string,
        title: typeof it.title === "string" ? it.title.slice(0, 200) : undefined,
        cwd: typeof it.cwd === "string" ? it.cwd.slice(0, 1000) : undefined,
      }));
      const result = await deleteSessionsBatch(ctx, { items, permanent: body.permanent === true });
      sendJson(res, 200, { ok: true, result, overview: await overview() });
    }),

    [API.config]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      if (body.permanentDelete !== undefined && typeof body.permanentDelete !== "boolean") {
        return sendJson(res, 400, { ok: false, error: "permanentDelete 必须为布尔值" });
      }
      const config = await saveConfig({ permanentDelete: body.permanentDelete as boolean | undefined });
      sendJson(res, 200, { ok: true, config });
    }),

    [API.restore]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const id = body.id;
      if (typeof id !== "string" || !/^[A-Za-z0-9._-]{8,160}$/.test(id) || id.includes("..")) {
        return sendJson(res, 400, { ok: false, error: "回收站条目 ID 不合法" });
      }
      const result = await restoreFromTrash(ctx, id);
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error || "还原失败" });
      sendJson(res, 200, { ok: true, overview: await overview() });
    }),

    [API.emptyTrash]: guard(async (req, res) => {
      const body = await postJson(req, res);
      if (!body) return;
      const result = await purgeTrash();
      sendJson(res, 200, { ok: true, count: result.count, overview: await overview() });
    }),
  };
}
