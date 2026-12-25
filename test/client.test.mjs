import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(fileURLToPath(new URL("..", import.meta.url)));

function loadClient() {
  const code = readFileSync(join(ROOT, "client.js"), "utf8");
  const loaded = [];
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (entry) => loaded.push(entry),
      },
    },
    document: { getElementById: () => null, head: { appendChild() {} }, createElement: () => ({}) },
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, config: {}, trash: [] }) }),
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: "client.js" });
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, "dsh-session-delete");
  const ReactStub = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (v) => [v, () => {}],
    useEffect: () => {},
  };
  return loaded[0].factory((name) => {
    assert.equal(name, "react", "client half must only require react");
    return ReactStub;
  });
}

test("client half registers context menu action and settings section", () => {
  const mod = loadClient();
  assert.equal(mod.name, "dsh-session-delete");
  assert.deepEqual(Array.from(mod.inject), ["slots", "locale", "contextMenus"]);
  assert.equal(typeof mod.apply, "function");

  const registered = { menus: [], sections: [], icons: [], dicts: [] };
  const ctx = {
    locale: {
      register: (ns, dict) => registered.dicts.push([ns, dict]),
      bind: (ns) => (key) => (registered.dicts.find(([n]) => n === ns)?.[1]?.zh?.[key]) || key,
    },
    contextMenus: {
      register: (contribution) => { registered.menus.push(contribution); return () => {}; },
    },
    slots: {
      inject: (name, fn) => fn(),
      register: (def, comp) => {
        if (def.name === "settings.section") registered.sections.push([def, comp]);
        if (def.name === "settings.section.icon") registered.icons.push([def, comp]);
        return () => {};
      },
    },
    effect: (fn) => fn(),
  };
  mod.apply(ctx);

  assert.equal(registered.menus.length, 1);
  const menu = registered.menus[0];
  assert.equal(menu.target, "session");
  assert.equal(menu.id, "sessionDelete.delete");
  assert.equal(menu.order, 700);
  const [action] = menu.resolve({ sessionId: "session-11111111-2222-4333-8444-555555555555", displayTitle: "测试" });
  assert.equal(action.label, "删除会话");
  assert.equal(action.danger, true);
  assert.equal(action.separatorBefore, true);
  assert.equal(action.afterContent, true);
  assert.equal(action.icon.key, "workspace.delete");
  assert.equal(typeof action.run, "function");
  assert.equal(registered.sections.length, 1);
  assert.equal(registered.sections[0][0].id, "session-delete");
  assert.equal(registered.icons.length, 1);
  assert.equal(registered.dicts[0][0], "sessionDelete");
});

test("host half registers all seven local API routes", async () => {
  const host = await import("file://" + join(ROOT, "dist", "index.mjs").replace(/\\/g, "/"));
  const paths = [];
  const ctx = {
    logger: { info() {} },
    inject: (names, cb) => {
      if (names.includes("webServer")) {
        cb({
          webServer: { register: (route) => { paths.push(route.path); return () => {}; } },
          effect: (fn) => fn(),
        });
      } else {
        cb({
          sessionQuery: {}, workspaceRegistry: {}, storageDomain: {},
          effect: (fn) => fn(),
        });
      }
    },
  };
  host.apply(ctx);
  assert.deepEqual(paths, [
    "/dsh-session-delete/api/overview",
    "/dsh-session-delete/api/sessions",
    "/dsh-session-delete/api/delete",
    "/dsh-session-delete/api/delete-batch",
    "/dsh-session-delete/api/config",
    "/dsh-session-delete/api/trash/restore",
    "/dsh-session-delete/api/trash/empty",
  ]);
});
