/**
 * DSH 会话删除插件 · 宿主半
 *
 * export const name 与 export function apply 是 Cordis 插件协议；
 * 浏览器半通过 package.json 的 exports["./client"] 与 dsh.client.platform 加载。
 */
import { appendFileSync, mkdirSync, statSync, truncateSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildRoutes } from "./routes.ts";
import { DSH_HOME, type HostContextLike } from "./delete-session.ts";

export const name = "dsh-session-delete";
const DSH_COMPAT_VERSION = "0.3.0-rc.2";
const LOG_PATH = join(DSH_HOME, "session-delete", "plugin.log");

export function apply(ctx: any, pluginConfig?: Record<string, unknown>): void {
  const log = (...args: unknown[]): void => {
    const line = `[${new Date().toISOString()}] [session-delete] ${args.map(a => String(a)).join(" ")}\n`;
    try {
      mkdirSync(dirname(LOG_PATH), { recursive: true });
      try {
        if (statSync(LOG_PATH).size > 256 * 1024) truncateSync(LOG_PATH, 0);
      } catch { /* new file */ }
      appendFileSync(LOG_PATH, line, "utf8");
    } catch { /* best-effort file log */ }
    try {
      ctx.logger?.info?.("[session-delete]", ...args);
    } catch {
      /* logger unavailable */
    }
  };
  void pluginConfig;

  // Cordis 的 ctx 属性访问必须先注入；用一个动态服务桥接对象按需读取。
  const services: Partial<HostContextLike> = {};
  ctx.inject(["sessionQuery", "workspaceRegistry", "storageDomain"], (scope: any) => {
    services.sessionQuery = scope.sessionQuery;
    services.workspaceRegistry = scope.workspaceRegistry;
    services.storageDomain = scope.storageDomain;
    scope.effect(() => () => {
      delete services.sessionQuery;
      delete services.workspaceRegistry;
      delete services.storageDomain;
    });
  });

  ctx.inject(["webServer"], (scope: any) => {
    const webServer = scope?.webServer ?? scope?.get?.("webServer");
    if (!webServer?.register) {
      log("webServer unavailable, API routes skipped");
      return;
    }
    const hostCtx: HostContextLike = {
      emit: (event: string, ...args: any[]) => ctx.emit(event, ...args),
      parallel: (event: string, payload?: any) => ctx.parallel(event, payload),
      get sessionQuery() { return services.sessionQuery; },
      get workspaceRegistry() { return services.workspaceRegistry; },
      get storageDomain() { return services.storageDomain; },
      logger: ctx.logger,
    };
    const routes = buildRoutes(hostCtx, log);
    for (const [path, handler] of Object.entries(routes)) {
      scope.effect(() => webServer.register({ kind: "exact", path, handler }), `session-delete: ${path}`);
    }
    log(`apply v${DSH_COMPAT_VERSION}, ${Object.keys(routes).length} local routes registered`);
  });
}
