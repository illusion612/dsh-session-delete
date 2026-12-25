# dsh-session-delete

在 DeepSeek Harness（0.3.0-rc.2）每个会话的「...」菜单中增加 **「删除会话」**。

DSH 原生只有「归档」：它仅把会话 ID 写入 `~/.dsh/storages/workspace.json` 的 `archivedSessionIds` 来隐藏并冻结会话，聊天日志、投影缓存和工作区登记都还在。本插件组合 DSH 现有服务完成真正的删除，详见 [docs/analysis.md](docs/analysis.md)。

## 效果图

会话「...」菜单底部新增红色危险项 **「删除会话」**：

![会话「...」菜单中的「删除会话」](docs/screenshot-menu.png)

设置页「会话删除」提供批量删除与回收站管理：

![设置页「会话删除」批量删除界面](docs/screenshot.png)

## 特性

- 会话「...」菜单底部新增红色「删除会话」（位于「归档」之后，复用 DSH 垃圾桶图标）
- 设置页「会话删除」提供 **批量删除会话**：列出全部侧边栏可见会话，支持搜索标题/ID/工作目录、按「全部 / 未归档 / 已归档」筛选、全选当前、勾选后一次删除（单批最多 200 个）
- 删除前确认弹窗，可选「彻底删除（不进回收站）」
- 默认把会话日志目录与投影缓存移入 `~/.dsh/session-delete-trash/`，设置页「会话删除」可还原或清空回收站
- 删除前调用官方 `workspaceRegistry.archiveSession(id, { stopActivity: true })` 停止运行中的 turn / job / subagent / schedule 并封住后续模型步骤
- 清掉 `archivedSessionIds` / `pinnedSessionIds` / 各工作区 `sessionIds`，并发出 `api-session/removed` 让前端会话列表即时刷新
- 同源本地 API，拒绝跨站请求；路径与会话 ID 严格校验，绝不触碰工作区目录

## 安装

标准方式（插件仓库根目录即插件包，需先推送到 GitHub 并添加 `dsh-plugin` topic）：

```bash
dsh plugin --profile desktop add github:illusion612/dsh-session-delete
```

`dsh` 不在 PATH 时可用 DSH 安装目录自带入口：

```bash
"D:/Program Files/deepseek-dsh/resources/runtime/cli/bin/dsh.cmd" plugin --profile desktop add github:illusion612/dsh-session-delete
```

本地开发 / 离线安装（先构建，产物 `dist/index.mjs` 与 `client.js` 已随仓库提交）：

```bash
npm install
npm run build:plugin
npm run install:plugin
```

**安装后必须完全退出并重启 DeepSeek Harness（含托盘）**，再打开任意会话的「...」菜单即可看到「删除会话」；批量删除入口在「设置 → 会话删除」。

## 数据与可逆性

| 动作 | 日志与缓存 | 工作区登记 | 可恢复 |
| --- | --- | --- | --- |
| 默认删除 | 移入 `~/.dsh/session-delete-trash/<时间>-<sessionId>/` | 清除 | 设置页「还原」 |
| 彻底删除 | 直接移除 | 清除 | 否 |

回收站记录 `meta.json`（原始标题、时间、归属工作区、归档/置顶状态），还原时一并恢复；还原后刷新页面或重启 DSH 以刷新会话列表。

## 开发

```bash
npm run build:plugin   # esbuild 打包宿主半 + 复制 client.js
npm test               # 路径/删除流程/回收站/API 守卫测试
```

## License

MIT
