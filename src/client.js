/* DSH 会话删除 · browser half
 *
 * 通过 ctx.contextMenus 向会话「...」菜单注入「删除会话」，
 * 同源调用 /dsh-session-delete/api/*；设置页提供「会话删除」（回收站/彻底删除）。
 * 只 require("react")，其余为原生 DOM + fetch。
 */
window.__ModuleLoader__.load({
  id: "dsh-session-delete",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;

    var NS = "sessionDelete";
    var API = {
      overview: "/dsh-session-delete/api/overview",
      sessions: "/dsh-session-delete/api/sessions",
      del: "/dsh-session-delete/api/delete",
      delBatch: "/dsh-session-delete/api/delete-batch",
      config: "/dsh-session-delete/api/config",
      restore: "/dsh-session-delete/api/trash/restore",
      emptyTrash: "/dsh-session-delete/api/trash/empty"
    };
    var STYLE_ID = "dsh-session-delete-style";
    var CSS = [
      ".dshsd-root{display:flex;flex-direction:column;gap:16px;padding:22px 26px 44px;max-width:780px;color:var(--dsw-alias-label-primary,#1c1d1f);font-size:13px;line-height:1.55}",
      ".dshsd-title{margin:0;font-size:17px;font-weight:600}",
      ".dshsd-sub{margin:4px 0 0;color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px}",
      ".dshsd-card{background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#fff));border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,rgba(0,0,0,.09)));border-radius:var(--dsw-radius-xl,14px);padding:16px 18px}",
      ".dshsd-card h3{margin:0 0 6px;font-size:14px;font-weight:600}",
      ".dshsd-desc{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;margin:0 0 12px}",
      ".dshsd-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.07))}",
      ".dshsd-row:first-of-type{border-top:none}",
      ".dshsd-btn{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 14px;border-radius:var(--dsw-radius-sm,8px);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));background:transparent;color:var(--dsw-alias-label-primary,#1c1d1f);font-size:13px;cursor:pointer;font-family:inherit}",
      ".dshsd-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}",
      ".dshsd-btn:disabled{opacity:.5;cursor:not-allowed}",
      ".dshsd-btn.danger{color:var(--dsw-alias-state-error-primary,#c5221f);border-color:rgba(197,34,31,.32)}",
      ".dshsd-btn.danger:hover:not(:disabled){background:rgba(197,34,31,.08)}",
      ".dshsd-btn.sm{height:26px;padding:0 10px;font-size:12px}",
      ".dshsd-toggle{display:inline-flex;align-items:center;gap:8px;cursor:pointer}",
      ".dshsd-toggle input{width:16px;height:16px;accent-color:var(--dsw-alias-state-business-primary,#4d6bfe)}",
      ".dshsd-msg{font-size:12px;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);margin-top:10px}",
      ".dshsd-msg.ok{color:var(--dsw-alias-state-success-primary,#188038);background:rgba(24,128,56,.08)}",
      ".dshsd-msg.err{color:var(--dsw-alias-state-error-primary,#c5221f);background:rgba(197,34,31,.08)}",
      ".dshsd-empty{color:var(--dsw-alias-label-tertiary,#8a8f98);font-size:12px;padding:14px 0;text-align:center}",
      ".dshsd-trash-name{font-weight:600;word-break:break-all}",
      ".dshsd-trash-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-top:2px;font-family:var(--dsw-font-mono,ui-monospace,monospace)}",
      ".dshsd-overlay{position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);padding:20px}",
      ".dshsd-dialog{width:100%;max-width:420px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#fff));color:var(--dsw-alias-label-primary,#1c1d1f);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:var(--dsw-radius-xl,14px);padding:20px 22px;box-shadow:0 16px 48px rgba(0,0,0,.22)}",
      ".dshsd-dialog h3{margin:0 0 8px;font-size:16px;font-weight:600}",
      ".dshsd-dialog p{margin:0 0 12px;font-size:13px;color:var(--dsw-alias-label-secondary,#5c6066);word-break:break-word}",
      ".dshsd-dialog .dshsd-strong{color:var(--dsw-alias-label-primary,#1c1d1f);font-weight:600}",
      ".dshsd-check{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#5c6066);margin:12px 0}",
      ".dshsd-check input{width:15px;height:15px;accent-color:var(--dsw-alias-state-error-primary,#c5221f)}",
      ".dshsd-foot{display:flex;justify-content:flex-end;gap:10px;margin-top:16px}",
      ".dshsd-toast{position:fixed;right:20px;bottom:20px;z-index:100001;max-width:380px;padding:10px 14px;border-radius:var(--dsw-radius-sm,8px);font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.18);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#fff));color:var(--dsw-alias-label-primary,#1c1d1f);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12))}",
      ".dshsd-toast.err{color:var(--dsw-alias-state-error-primary,#c5221f)}",
      ".dshsd-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px}",
      ".dshsd-input,.dshsd-select{height:30px;padding:0 10px;border-radius:var(--dsw-radius-sm,8px);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));background:transparent;color:var(--dsw-alias-label-primary,#1c1d1f);font-size:12px;font-family:inherit}",
      ".dshsd-input{min-width:170px;flex:1}",
      ".dshsd-list{max-height:320px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.09));border-radius:var(--dsw-radius-sm,8px)}",
      ".dshsd-item{display:flex;align-items:flex-start;gap:10px;padding:8px 10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.07))}",
      ".dshsd-item:first-of-type{border-top:none}",
      ".dshsd-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.035))}",
      ".dshsd-item input{width:15px;height:15px;margin-top:2px;flex:none;accent-color:var(--dsw-alias-state-business-primary,#4d6bfe)}",
      ".dshsd-item-main{min-width:0;flex:1}",
      ".dshsd-item-title{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".dshsd-item-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-top:2px;font-family:var(--dsw-font-mono,ui-monospace,monospace)}",
      ".dshsd-tag{display:inline-block;padding:0 5px;border-radius:4px;font-size:11px;margin-right:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));color:var(--dsw-alias-label-secondary,#5c6066);font-family:var(--dsw-font-sans,inherit)}",
      ".dshsd-preview{max-height:140px;overflow:auto;margin:0 0 12px;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04));font-size:12px;line-height:1.7}",
      ".dshsd-preview div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".dshsd-count{font-size:12px;color:var(--dsw-alias-label-secondary,#5c6066);margin-left:auto}"
    ].join("\n");

    function ensureStyle() {
      if (document.getElementById(STYLE_ID)) return;
      var el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    function toast(text, isError) {
      var old = document.getElementById("dshsd-toast");
      if (old) old.remove();
      var el = document.createElement("div");
      el.id = "dshsd-toast";
      el.className = "dshsd-toast" + (isError ? " err" : "");
      el.textContent = text;
      document.body.appendChild(el);
      setTimeout(function () { if (el.parentNode) el.remove(); }, 3600);
    }

    function requestJson(url, body) {
      return fetch(url, body === undefined
        ? { method: "GET", credentials: "same-origin", headers: { "content-type": "application/json" } }
        : {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        }).then(function (r) {
        return r.json().then(function (data) {
          if (!r.ok || data && data.ok === false) {
            throw new Error((data && data.error) || ("请求失败：" + r.status));
          }
          return data;
        });
      });
    }

    function getConfig() {
      return requestJson(API.overview).then(function (r) { return r.config || {}; });
    }

    function openDeleteDialog(target, t, getConfig) {
      var old = document.getElementById("dshsd-modal");
      if (old) old.remove();
      var sessionId = target.sessionId;
      var title = target.displayTitle || sessionId;
      var overlay = document.createElement("div");
      overlay.id = "dshsd-modal";
      overlay.className = "dshsd-overlay";

      var dialog = document.createElement("div");
      dialog.className = "dshsd-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");

      var heading = document.createElement("h3");
      heading.textContent = t("dialog.title");
      var desc = document.createElement("p");
      desc.appendChild(document.createTextNode(t("dialog.desc") + " "));
      var strong = document.createElement("span");
      strong.className = "dshsd-strong";
      strong.textContent = title;
      desc.appendChild(strong);
      desc.appendChild(document.createTextNode("？"));

      var checkLabel = document.createElement("label");
      checkLabel.className = "dshsd-check";
      var check = document.createElement("input");
      check.type = "checkbox";
      checkLabel.appendChild(check);
      checkLabel.appendChild(document.createTextNode(t("dialog.purge")));

      var errEl = document.createElement("div");
      errEl.className = "dshsd-msg err";
      errEl.style.display = "none";

      var foot = document.createElement("div");
      foot.className = "dshsd-foot";
      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "dshsd-btn";
      cancelBtn.textContent = t("dialog.cancel");
      var okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "dshsd-btn danger";
      okBtn.textContent = t("dialog.confirm");
      foot.appendChild(cancelBtn);
      foot.appendChild(okBtn);

      dialog.appendChild(heading);
      dialog.appendChild(desc);
      dialog.appendChild(checkLabel);
      dialog.appendChild(errEl);
      dialog.appendChild(foot);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      var closed = false;
      function close() {
        if (closed) return;
        closed = true;
        document.removeEventListener("keydown", onKey);
        if (overlay.parentNode) overlay.remove();
      }
      function onKey(e) { if (e.key === "Escape") close(); }
      document.addEventListener("keydown", onKey);
      overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) close(); });
      cancelBtn.addEventListener("click", close);

      getConfig().then(function (cfg) {
        if (cfg && cfg.permanentDelete === true) {
          check.checked = true;
          check.disabled = true;
        }
      }).catch(function () {});

      okBtn.addEventListener("click", function () {
        okBtn.disabled = true;
        cancelBtn.disabled = true;
        errEl.style.display = "none";
        var purge = check.checked;
        requestJson(API.del, { sessionId: sessionId, title: title, permanent: purge }).then(function () {
          close();
          toast(purge ? t("toast.purged") : t("toast.trashed"));
        }).catch(function (e) {
          errEl.textContent = e && e.message ? e.message : String(e);
          errEl.style.display = "block";
          okBtn.disabled = false;
          cancelBtn.disabled = false;
        });
      });
      cancelBtn.focus();
    }

    function openBatchDeleteDialog(items, getConfig, onDone) {
      var old = document.getElementById("dshsd-modal");
      if (old) old.remove();
      var count = items.length;
      var overlay = document.createElement("div");
      overlay.id = "dshsd-modal";
      overlay.className = "dshsd-overlay";

      var dialog = document.createElement("div");
      dialog.className = "dshsd-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");

      var heading = document.createElement("h3");
      heading.textContent = "批量删除会话";
      var desc = document.createElement("p");
      desc.appendChild(document.createTextNode("确定删除选中的 "));
      var strong = document.createElement("span");
      strong.className = "dshsd-strong";
      strong.textContent = String(count) + " 个会话";
      desc.appendChild(strong);
      desc.appendChild(document.createTextNode("？删除后将立即从会话列表中移除。"));

      var preview = document.createElement("div");
      preview.className = "dshsd-preview";
      for (var i = 0; i < Math.min(count, 8); i++) {
        var row = document.createElement("div");
        row.textContent = items[i].title || items[i].sessionId;
        preview.appendChild(row);
      }
      if (count > 8) {
        var more = document.createElement("div");
        more.textContent = "… 以及另外 " + (count - 8) + " 个会话";
        preview.appendChild(more);
      }

      var checkLabel = document.createElement("label");
      checkLabel.className = "dshsd-check";
      var check = document.createElement("input");
      check.type = "checkbox";
      checkLabel.appendChild(check);
      checkLabel.appendChild(document.createTextNode("彻底删除（不进回收站，不可恢复）"));

      var errEl = document.createElement("div");
      errEl.className = "dshsd-msg err";
      errEl.style.display = "none";

      var foot = document.createElement("div");
      foot.className = "dshsd-foot";
      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "dshsd-btn";
      cancelBtn.textContent = "取消";
      var okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "dshsd-btn danger";
      okBtn.textContent = "删除 " + count + " 个会话";
      foot.appendChild(cancelBtn);
      foot.appendChild(okBtn);

      dialog.appendChild(heading);
      dialog.appendChild(desc);
      dialog.appendChild(preview);
      dialog.appendChild(checkLabel);
      dialog.appendChild(errEl);
      dialog.appendChild(foot);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      var closed = false;
      function close() {
        if (closed) return;
        closed = true;
        document.removeEventListener("keydown", onKey);
        if (overlay.parentNode) overlay.remove();
      }
      function onKey(e) { if (e.key === "Escape") close(); }
      document.addEventListener("keydown", onKey);
      overlay.addEventListener("mousedown", function (e) { if (e.target === overlay) close(); });
      cancelBtn.addEventListener("click", close);

      getConfig().then(function (cfg) {
        if (cfg && cfg.permanentDelete === true) {
          check.checked = true;
          check.disabled = true;
        }
      }).catch(function () {});

      okBtn.addEventListener("click", function () {
        okBtn.disabled = true;
        cancelBtn.disabled = true;
        errEl.style.display = "none";
        var purge = check.checked;
        var payload = {
          permanent: purge,
          items: items.map(function (it) {
            return { sessionId: it.sessionId, title: it.title, cwd: it.cwd };
          })
        };
        requestJson(API.delBatch, payload).then(function (res) {
          close();
          var r = res.result || {};
          var msg = "已删除 " + (r.succeeded || 0) + " 个会话" + (purge ? "（彻底删除）" : "（已移入回收站）");
          if (r.failed) msg += "，" + r.failed + " 个失败";
          toast(msg, r.failed > 0);
          onDone(res.overview);
        }).catch(function (e) {
          errEl.textContent = e && e.message ? e.message : String(e);
          errEl.style.display = "block";
          okBtn.disabled = false;
          cancelBtn.disabled = false;
        });
      });
      cancelBtn.focus();
    }

    function SettingsSection() {
      var state = useState({
        loading: true, config: { permanentDelete: false }, trash: [], sessions: [],
        selected: [], query: "", filter: "all", error: "", busy: false, batchBusy: false
      });
      var data = state[0], setData = state[1];
      function patch(fn) { setData(function (prev) { return Object.assign({}, prev, fn(prev)); }); }
      function applyOverview(overview) {
        patch(function () {
          return {
            config: (overview && overview.config) || {},
            trash: (overview && overview.trash) || []
          };
        });
      }
      function load() {
        Promise.all([requestJson(API.overview), requestJson(API.sessions)]).then(function (res) {
          setData(function (prev) {
            return Object.assign({}, prev, {
              loading: false,
              config: (res[0] && res[0].config) || {},
              trash: (res[0] && res[0].trash) || [],
              sessions: (res[1] && res[1].sessions) || [],
              selected: [], error: "", busy: false, batchBusy: false
            });
          });
        }).catch(function (e) {
          patch(function (prev) { return { loading: false, error: e.message || String(e), busy: false, batchBusy: false }; });
        });
      }
      useEffect(function () { load(); }, []);
      function setBusy(v) { patch(function () { return { busy: v, error: "" }; }); }
      function savePermanent(v) {
        setBusy(true);
        requestJson(API.config, { permanentDelete: v }).then(function (res) {
          patch(function (prev) {
            return { busy: false, config: (res && res.config) || Object.assign({}, prev.config, { permanentDelete: v }), error: "" };
          });
        }).catch(function (e) { patch(function () { return { busy: false, error: e.message || String(e) }; }); });
      }
      function restore(id) {
        setBusy(true);
        requestJson(API.restore, { id: id }).then(function (res) {
          applyOverview(res);
          patch(function () { return { busy: false, error: "" }; });
          toast("已还原，刷新页面或重启 DSH 后会话列表将更新");
        }).catch(function (e) { patch(function () { return { busy: false, error: e.message || String(e) }; }); });
      }
      function emptyTrash() {
        if (!window.confirm("确定清空回收站？此操作不可恢复。")) return;
        setBusy(true);
        requestJson(API.emptyTrash, {}).then(function (res) {
          applyOverview(res);
          patch(function () { return { busy: false, error: "" }; });
          toast("回收站已清空");
        }).catch(function (e) { patch(function () { return { busy: false, error: e.message || String(e) }; }); });
      }
      function toggleSelect(id) {
        patch(function (prev) {
          var next = prev.selected.indexOf(id) >= 0
            ? prev.selected.filter(function (x) { return x !== id; })
            : prev.selected.concat([id]);
          return { selected: next };
        });
      }
      function selectAllVisible(visible) {
        patch(function (prev) {
          var ids = visible.map(function (s) { return s.sessionId; });
          var all = ids.length > 0 && ids.every(function (id) { return prev.selected.indexOf(id) >= 0; });
          var next = all
            ? prev.selected.filter(function (id) { return ids.indexOf(id) < 0; })
            : prev.selected.concat(ids.filter(function (id) { return prev.selected.indexOf(id) < 0; }));
          return { selected: next };
        });
      }
      function startBatchDelete(selectedItems) {
        if (!selectedItems.length) return;
        openBatchDeleteDialog(selectedItems, getConfig, function (overview) {
          applyOverview(overview);
          load();
        });
      }

      var q = data.query.trim().toLowerCase();
      var visible = data.sessions.filter(function (s) {
        if (data.filter === "active" && s.archived) return false;
        if (data.filter === "archived" && !s.archived) return false;
        if (!q) return true;
        return (s.title || "").toLowerCase().indexOf(q) >= 0
          || (s.sessionId || "").toLowerCase().indexOf(q) >= 0
          || (s.cwd || "").toLowerCase().indexOf(q) >= 0;
      });
      var selectedItems = data.sessions.filter(function (s) { return data.selected.indexOf(s.sessionId) >= 0; });
      var selectedVisible = visible.length > 0 && visible.every(function (s) { return data.selected.indexOf(s.sessionId) >= 0; });

      var sessionRows = visible.map(function (s) {
        var selected = data.selected.indexOf(s.sessionId) >= 0;
        var meta = [];
        if (s.archived) meta.push("已归档");
        if (s.pinned) meta.push("已置顶");
        if (s.updatedAt) meta.push(new Date(s.updatedAt).toLocaleString());
        meta.push(s.sessionId);
        return h("label", { className: "dshsd-item", key: s.sessionId },
          h("input", { type: "checkbox", checked: selected, onChange: function () { toggleSelect(s.sessionId); } }),
          h("div", { className: "dshsd-item-main" },
            h("div", { className: "dshsd-item-title" }, s.title || s.sessionId),
            h("div", { className: "dshsd-item-meta" },
              meta.map(function (m, idx) {
                return idx === 0 && s.archived ? h("span", { className: "dshsd-tag", key: "t" }, m) : (idx > 0 ? " · " + m : m);
              })
            )
          )
        );
      });

      var trashItems = data.trash.map(function (entry) {
        return h("div", { className: "dshsd-row", key: entry.id },
          h("div", null,
            h("div", { className: "dshsd-trash-name" }, entry.title || entry.sessionId),
            h("div", { className: "dshsd-trash-meta" }, (entry.deletedAt || "").replace("T", " ").slice(0, 19) + " · " + entry.sessionId)
          ),
          h("button", { type: "button", className: "dshsd-btn sm", disabled: data.busy, onClick: function () { restore(entry.id); } }, "还原")
        );
      });

      return h("div", { className: "dshsd-root" },
        h("h2", { className: "dshsd-title" }, "会话删除"),
        h("p", { className: "dshsd-sub" }, "在任意会话的「...」菜单中删除单个会话，或在下方勾选批量删除；默认移入回收站，可随时还原。"),
        h("div", { className: "dshsd-card" },
          h("div", { className: "dshsd-row" },
            h("div", null,
              h("h3", null, "批量删除会话"),
              h("p", { className: "dshsd-desc" }, "共 " + data.sessions.length + " 个会话 · 仅显示侧边栏可见会话（不含子代理/侧栏外会话）")
            ),
            h("button", { type: "button", className: "dshsd-btn sm", disabled: data.loading, onClick: load }, "刷新")
          ),
          h("div", { className: "dshsd-toolbar" },
            h("input", {
              type: "search", className: "dshsd-input", placeholder: "搜索标题、会话 ID 或工作目录",
              value: data.query, onChange: function (e) { patch(function () { return { query: e.target.value }; }); }
            }),
            h("select", {
              className: "dshsd-select", value: data.filter,
              onChange: function (e) { patch(function () { return { filter: e.target.value }; }); }
            },
              h("option", { value: "all" }, "全部"),
              h("option", { value: "active" }, "未归档"),
              h("option", { value: "archived" }, "已归档")
            ),
            h("button", {
              type: "button", className: "dshsd-btn sm", disabled: visible.length === 0,
              onClick: function () { selectAllVisible(visible); }
            }, selectedVisible ? "取消全选" : "全选当前"),
            h("button", {
              type: "button", className: "dshsd-btn sm danger", disabled: selectedItems.length === 0,
              onClick: function () { startBatchDelete(selectedItems); }
            }, "删除所选 (" + selectedItems.length + ")")
          ),
          data.loading ? h("div", { className: "dshsd-empty" }, "加载中…")
            : (sessionRows.length ? h("div", { className: "dshsd-list" }, sessionRows)
              : h("div", { className: "dshsd-empty" }, data.sessions.length ? "没有匹配的会话" : "暂无会话"))
        ),
        h("div", { className: "dshsd-card" },
          h("h3", null, "删除方式"),
          h("p", { className: "dshsd-desc" }, "开启后删除将直接移除会话日志与投影缓存，不经过回收站。"),
          h("label", { className: "dshsd-toggle" },
            h("input", {
              type: "checkbox", checked: data.config.permanentDelete === true, disabled: data.busy,
              onChange: function (e) { savePermanent(e.target.checked); }
            }),
            h("span", null, "彻底删除（不进回收站）")
          )
        ),
        h("div", { className: "dshsd-card" },
          h("div", { className: "dshsd-row" },
            h("div", null,
              h("h3", null, "回收站"),
              h("p", { className: "dshsd-desc" }, data.trash.length + " 个会话 · 仅存放会话日志与缓存，不含工作区目录")
            ),
            data.trash.length > 0 ? h("button", {
              type: "button", className: "dshsd-btn sm danger", disabled: data.busy, onClick: emptyTrash
            }, "清空回收站") : null
          ),
          data.loading ? h("div", { className: "dshsd-empty" }, "加载中…") : (trashItems.length ? trashItems : h("div", { className: "dshsd-empty" }, "回收站为空"))
        ),
        data.error ? h("div", { className: "dshsd-msg err" }, data.error) : null
      );
    }

    function NavIcon() {
      return h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none" },
        h("path", {
          d: "M3 4.5h10M6 4.5V3.2c0-.4.3-.7.7-.7h2.6c.4 0 .7.3.7.7v1.3M4.5 4.5l.6 8c0 .5.4.8.9.8h4c.5 0 .9-.3.9-.8l.6-8M6.7 7v4M9.3 7v4",
          stroke: "currentColor", "stroke-width": 1.25, "stroke-linecap": "round", "stroke-linejoin": "round"
        })
      );
    }

    var DICT = {
      zh: {
        "menu.delete": "删除会话",
        "dialog.title": "删除会话",
        "dialog.desc": "确定删除会话",
        "dialog.purge": "彻底删除（不进回收站，不可恢复）",
        "dialog.cancel": "取消",
        "dialog.confirm": "删除",
        "toast.trashed": "会话已删除并移入回收站",
        "toast.purged": "会话已彻底删除"
      },
      en: {
        "menu.delete": "Delete session",
        "dialog.title": "Delete session",
        "dialog.desc": "Delete session",
        "dialog.purge": "Permanently delete (skip trash, cannot be undone)",
        "dialog.cancel": "Cancel",
        "dialog.confirm": "Delete",
        "toast.trashed": "Session moved to trash",
        "toast.purged": "Session permanently deleted"
      }
    };

    function apply(ctx) {
      ensureStyle();
      ctx.effect(() => ctx.locale.register(NS, DICT), "session-delete: dictionaries");
      var t = ctx.locale.bind(NS);

      ctx.effect(() => ctx.contextMenus.register({
        id: "sessionDelete.delete",
        target: "session",
        order: 700,
        observe: function () { return [ctx.locale]; },
        resolve: function (target) {
          return [{
            id: "delete",
            label: t("menu.delete"),
            icon: { key: "workspace.delete" },
            danger: true,
            separatorBefore: true,
            afterContent: true,
            run: function () { openDeleteDialog(target, t, getConfig); }
          }];
        }
      }), "session-delete: session menu");

      ctx.slots.inject("settings.section", function () {
        return ctx.slots.register(
          { name: "settings.section", id: "session-delete", order: 40, locale: NS, label: function () { return "会话删除"; } },
          SettingsSection
        );
      });
      ctx.slots.inject("settings.section.icon", function () {
        return ctx.slots.register({ name: "settings.section.icon", id: "session-delete", order: 40 }, NavIcon);
      });
    }

    exports.name = "dsh-session-delete";
    exports.inject = ["slots", "locale", "contextMenus"];
    exports.apply = apply;
    return module.exports;
  }
});
