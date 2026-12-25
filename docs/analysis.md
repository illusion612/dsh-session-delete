# DSH「删除会话」可行性与影响分析（基于 0.3.0-rc.2）

## 1. 归档到底做了什么

从 `app.asar` 内源码确认：

- `@deepseek-ai/dsh-client-ui-workspace/src/client/session-actions/context-menus.tsx` 注册了 `session.archive` 菜单项（order 600），调用 `archiveSession` / `unarchiveSession`。
- `@deepseek-ai/dsh-api-workspace-controller/src/commands.ts` → `ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity })`。
- `@deepseek-ai/dsh-workspace/src/index.ts` 中 `archiveSession` 的实际动作：
  1. 校验会话存在（`sessionKnown`）；
  2. 不带 `stopActivity` 时，通过 `workspace/session-activity` waterfall 询问运行中的工作（turn / job / subagent / schedule），有活动则拒绝（`workspace/session-active`）；
  3. 把 `sessionId` 追加到 `~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds`，并从 `pinnedSessionIds` 移除；
  4. 带 `stopActivity: true` 时触发 `workspace/session-stop`（`agent.cancel({kind:'user'})`、杀 job、取消 subagent、删 schedule）；
  5. 触发 `workspace/session-archived` 后续准入。
- `@deepseek-ai/dsh-api-session-controller/src/archived-session-gate.ts` 通过 `agent/pre-step` 拦截归档会话及其子会话，阻止后续模型步骤。
- **关键结论**：归档只动 `workspace.json` 里的一个 ID 集合，**日志、投影缓存、工作区 `sessionIds` 全部保留**，所以是「隐藏 + 冻结」，不是删除。

## 2. 会话相关的数据落盘位置

| 路径 | 作用 | 删除时必须处理 |
| --- | --- | --- |
| `~/.dsh/storages/workspace.json` | `global.archivedSessionIds`、`pinnedSessionIds`、`tables.workspaces.<id>.sessionIds` | 是（否则残留幽灵 ID，或还原/归档状态污染） |
| `~/.dsh/sessions/<projectKey>/<session-id>/session.v4.jsonl.zstd` | 会话事件日志（DSH 用 `projectKey(cwd)` + `encodeSegment(id)` 定位） | 是（真正占空间、承载聊天历史） |
| `~/.dsh/storages/session_projcache/sessions/<session-id>.json` | 会话投影缓存（标题/统计等） | 是（否则搜索/列表缓存仍能看到旧摘要） |
| `~/.dsh/profiles/<profile>/node_modules/...` | 插件与配置 | 否 |
| 会话引用的工作区文件、附件 | 用户工作产物 | **绝不删除** |

## 3. DSH 官方是否提供删除 API

检索 `@deepseek-ai/dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-session-persistence`、`dsh-session-store` 的所有源码：**没有 `deleteSession` / `removeSession` 远程方法或持久化删除接口**。只有 `workspace.delete`（删除工作区登记，注释明确写明「directory and Session logs remain」）。

因此插件必须组合现有能力实现删除，属于「宿主半直接操作 DSH 数据 + 官方事件通知」的方案。

## 4. 删除的影响与风险

1. **不可逆性**：删除后聊天历史无法在 DSH 内找回。→ 插件默认把日志目录与投影缓存移入 `~/.dsh/session-delete-trash/<时间>-<sessionId>/` 并记录 `meta.json`，设置页可还原；提供「彻底删除」开关与确认弹窗。
2. **运行中任务**：若会话正在跑 turn / job / subagent / schedule，直接删日志可能造成边删边写、文件被重建、后台任务异常。→ 先调用官方 `workspaceRegistry.archiveSession(id, { stopActivity: true })` 停掉全部活动并激活 `agent/pre-step` 门禁，等待 350ms 后移动文件。
3. **前端列表刷新**：`api-session/removed` 在 `dsh-api-session-controller/src/remote-events.ts` 白名单中，宿主 `ctx.emit('api-session/removed', sessionId)` 会让客户端 `handleSessionRemoved` 立即移除该行；工作区登记通过 `ctx.storageDomain.get('workspace')` 写入，会触发 `domain/changed`，工作区订阅同步更新。
4. **当前正打开的会话**：若删除的是当前打开的会话，客户端会标记 `hostOmitted`；用户切回其他会话即可，历史面板不应再尝试打开它。
5. **手机端 / 远程 sessionQuery**：手机桥（dsh-phone-bridge）每次 list 都从宿主 `sessionQuery.listSessions()` 读磁盘，删除后自动消失；已缓存的手机端页面需下拉刷新/重连。
6. **搜索与统计**：投影缓存随日志一起移走，避免搜索索引残留；全局统计/日志导出在会话不存在时返回错误属预期。
7. **工作区目录安全**：只删除 `sessions/` 下对应会话目录（目录为空时保留项目目录），绝不触碰工作区文件；路径均做 `within(DSH_HOME, ...)` 校验与 `sessionId` 白名单正则校验。

## 5. 菜单扩展点（为什么插件可以做到）

- 会话行「...」按钮是 `contextMenu.button` 工厂，target 为 `{ kind: 'session', value: { sessionId, displayTitle } }`（`dsh-client-ui-workspace/src/client/rows/Rows.tsx`）。
- 客户端半可用 `ctx.contextMenus.register({ id, target: 'session', order, resolve })` 注入菜单项；`MenuOverlay` 把 `afterContent: true` 的项放在底部（与内置「归档/取消归档」同一区域），支持 `danger: true`、`separatorBefore: true`、`icon: { key: 'workspace.delete' }` 复用 DSH 内置垃圾桶图标。
- 本插件以 `order: 700` 注册在归档（600）之后，菜单显示顺序为：置顶 / 重命名 / 标记已读 / 分支 / 复制 ID / 归档 / **删除会话**。
