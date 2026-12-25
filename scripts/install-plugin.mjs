#!/usr/bin/env node
/**
 * 本地开发 / 离线安装脚本（标准发布方式仍是 dsh plugin add github:<owner>/<repo>）
 *
 *   node scripts/install-plugin.mjs                    # 安装/更新到 desktop profile
 *   node scripts/install-plugin.mjs --profile web       # 指定 profile
 *   node scripts/install-plugin.mjs --dsh-home <dir>    # 指定 DSH_HOME（沙箱测试）
 *   node scripts/install-plugin.mjs --dry-run
 *   node scripts/install-plugin.mjs --uninstall
 *
 * 用 DSH 内置 pnpm 把插件注册到 profile，保证 package.json / pnpm-lock.yaml /
 * node_modules/.modules.yaml 与实际加载目录保持一致；pnpm 不可用时退回目录链接。
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "dsh-session-delete";
const argv = process.argv.slice(2);
const flag = (n) => argv.includes("--" + n);
const opt = (n, d = "") => {
  const i = argv.indexOf("--" + n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const DRY_RUN = flag("dry-run");
const UNINSTALL = flag("uninstall");
const DSH_HOME = resolve(opt("dsh-home") || process.env.DSH_HOME || join(homedir(), ".dsh"));
const PROFILE = opt("profile", "desktop");
const PROFILE_DIR = join(DSH_HOME, "profiles", PROFILE);
const PLUGIN_DIR = join(DSH_HOME, "plugins", NAME);
const LINK_DIR = join(PROFILE_DIR, "node_modules", NAME);
const FILES = ["package.json", "cordis.patch.yml", "dist/index.mjs", "client.js"];
const FILE_REF = `file:../../plugins/${NAME}`;

const die = (m) => { console.error("  ✗ " + m); process.exit(1); };
const info = (m) => console.log("  " + m);
const readJsonc = (f) => JSON.parse(readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, ""));
const writeAtomic = (p, s) => {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  writeFileSync(tmp, s);
  renameSync(tmp, p);
};
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
function backup() {
  const dir = join(DSH_HOME, "plugin-backups", `${stamp()}-${NAME}`);
  mkdirSync(dir, { recursive: true });
  for (const f of ["package.json", "cordis.yml", "cordis.patch.yml", "pnpm-lock.yaml", "pnpm-workspace.yaml"]) {
    const src = join(PROFILE_DIR, f);
    if (existsSync(src)) copyFileSync(src, join(dir, f));
  }
  return dir;
}
function updateProfile(add) {
  const p = join(PROFILE_DIR, "package.json");
  if (!existsSync(p)) die("找不到 profile package.json：" + p);
  const pj = readJsonc(p);
  pj.dsh ||= {};
  pj.dsh.profile ||= {};
  const bundles = Array.isArray(pj.dsh.profile.bundles) ? pj.dsh.profile.bundles : [];
  const idx = bundles.indexOf(NAME);
  if (add && idx < 0) bundles.push(NAME);
  if (!add && idx >= 0) bundles.splice(idx, 1);
  pj.dsh.profile.bundles = bundles;
  pj.dependencies ||= {};
  if (add) pj.dependencies[NAME] = FILE_REF;
  else delete pj.dependencies[NAME];
  writeAtomic(p, JSON.stringify(pj, null, 2) + "\n");
}
function copyFiles(target) {
  mkdirSync(join(target, "dist"), { recursive: true });
  for (const rel of FILES) {
    const src = join(ROOT, rel);
    if (!existsSync(src)) die(`找不到 ${rel}，请先运行 npm run build:plugin`);
    const dst = join(target, rel);
    const tmp = dst + ".tmp";
    copyFileSync(src, tmp);
    renameSync(tmp, dst);
  }
}
function syncLink() {
  mkdirSync(join(PROFILE_DIR, "node_modules"), { recursive: true });
  rmSync(LINK_DIR, { recursive: true, force: true });
  try {
    symlinkSync(PLUGIN_DIR, LINK_DIR, process.platform === "win32" ? "junction" : "dir");
  } catch {
    copyFiles(LINK_DIR); // 无法创建链接时退化为实体拷贝
  }
}

/** 定位 DSH 桌面端内置的 node + pnpm，与 DSH 管理 profile 的方式保持一致。 */
function findBundledPnpm() {
  const candidates = [];
  const add = (root) => {
    if (!root) return;
    const deps = join(root, "resources", "runtime", "primary-runtime", "dependencies");
    candidates.push({
      node: join(deps, "node", "bin", "node.exe"),
      nodeAlt: join(deps, "node", "node.exe"),
      pnpm: join(deps, "pnpm", "bin", "pnpm.mjs"),
    });
    candidates.push({
      node: join(deps, "node", "bin", "node"),
      pnpm: join(deps, "pnpm", "bin", "pnpm.mjs"),
    });
  };
  add(opt("dsh-install") || process.env.DSH_DESKTOP_INSTALL);
  if (process.env.LOCALAPPDATA) add(join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness"));
  if (process.env.ProgramFiles) add(join(process.env.ProgramFiles, "DeepSeek Harness"));
  add("D:\\Program Files\\deepseek-dsh");
  add("C:\\Program Files\\deepseek-dsh");
  for (const c of candidates) {
    const node = existsSync(c.node) ? c.node : existsSync(c.nodeAlt) ? c.nodeAlt : null;
    if (node && c.pnpm && existsSync(c.pnpm)) return { node, pnpm: c.pnpm };
  }
  return null;
}
function runPnpm(args) {
  const tool = findBundledPnpm();
  if (!tool) return { ok: false, reason: "bundled-pnpm-not-found" };
  info(`pnpm ${args.join(" ")}`);
  const r = spawnSync(tool.node, [tool.pnpm, ...args], {
    cwd: PROFILE_DIR,
    stdio: "inherit",
    env: { ...process.env, npm_config_update_notifier: "false" },
  });
  return { ok: r.status === 0, reason: "exit " + r.status };
}

console.log(`\n  ${NAME} · ${UNINSTALL ? "卸载" : "安装"}\n  ──────────────────────────────`);
info(`DSH_HOME ${DSH_HOME}`);
info(`profile  ${PROFILE}`);
if (DRY_RUN) { info("dry-run：不写任何文件"); process.exit(0); }
if (!existsSync(PROFILE_DIR)) die("找不到 profile 目录：" + PROFILE_DIR);
const bak = backup();
info(`已备份 → ${bak}`);

if (UNINSTALL) {
  const r = runPnpm(["remove", NAME]);
  if (!r.ok) info(`pnpm remove 未成功（${r.reason}），改为手动移除。`);
  updateProfile(false);
  rmSync(LINK_DIR, { recursive: true, force: true });
  info("✓ 已从 profile 移除，回收站数据保留在 " + join(DSH_HOME, "session-delete-trash"));
  info("请完全退出并重启 DSH 生效。");
} else {
  copyFiles(PLUGIN_DIR);
  updateProfile(true);
  const r = runPnpm(["add", "--force", FILE_REF]);
  if (!r.ok) {
    info(`pnpm add 未成功（${r.reason}），改用目录链接方式。`);
    syncLink();
  }
  // pnpm 可能重写 package.json；再次确认 bundles 与依赖都存在。
  updateProfile(true);
  if (!existsSync(join(LINK_DIR, "package.json"))) syncLink();
  // 确保 DSH 实际加载的 profile/node_modules/<name> 始终是最新产物
  copyFiles(LINK_DIR);
  for (const rel of FILES) {
    if (!existsSync(join(LINK_DIR, rel))) die("安装校验失败，缺少 " + rel);
  }
  info(`✓ 已安装到 ${LINK_DIR}`);
  info("请完全退出并重启 DSH 生效（菜单项在会话「...」中）。");
}
