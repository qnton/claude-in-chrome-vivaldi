// Makes the unmodified "Claude in Chrome" bundle work in Vivaldi (measured on 8.3.4191.64).
// Loaded before the bundle in the service worker and in the extension pages.
//
// Vivaldi differs from Chrome in three ways the extension depends on:
//   1. A side panel is hosted in a hidden tab, so tabs.getCurrent() and sender.tab are set.
//      Chrome leaves both undefined, and the extension uses that to recognise its panel.
//   2. runtime.getContexts() does not report side panels.
//   3. tabs.group() returns an id, but the group does not exist afterwards.
(() => {
  const PANEL_URL = chrome.runtime.getURL("sidepanel.html");
  const isPanelUrl = (url) =>
    typeof url === "string" &&
    (url === PANEL_URL || url.startsWith(PANEL_URL + "?")) &&
    new URL(url).searchParams.get("mode") !== "window";
  const define = (obj, name, value) =>
    Object.defineProperty(obj, name, { value, configurable: true, writable: true });
  const native = (obj, name) => obj[name].bind(obj);

  const tabs = chrome.tabs;
  const tabGroups = chrome.tabGroups;
  const getTab = native(tabs, "get");
  const queryTabs = native(tabs, "query");

  // Calls with a callback go to Vivaldi untouched: the extension opens the panel from such a
  // callback, and an extra async step would lose the user gesture that sidePanel.open() needs.
  const override = (obj, name, fn) => {
    const original = native(obj, name);
    define(obj, name, (...args) =>
      typeof args[args.length - 1] === "function" ? original(...args) : fn(...args),
    );
  };

  // --- 1. Side panel identity -------------------------------------------------------------

  if (typeof document !== "undefined" && isPanelUrl(location.href)) {
    const getCurrent = native(tabs, "getCurrent");
    override(tabs, "getCurrent", async () => {
      const host = await getCurrent();
      // The hidden host tab is never listed. A real tab showing sidepanel.html is, and stays one.
      return host && (await queryTabs({})).some((t) => t.id === host.id) ? host : undefined;
    });
  }

  // sender.url and sender.tab.url are set by the browser, so a web page cannot forge them.
  const fromPanel = (s) => s?.id === chrome.runtime.id && s.frameId === 0 && isPanelUrl(s.url);
  const fromFrameInPanel = (s) => isPanelUrl(s?.tab?.url);
  const withoutTab = ({ tab, ...sender }) => sender;

  const wrapEvent = (event, wrap) => {
    const wrapped = new WeakMap();
    const [add, remove, has] = ["addListener", "removeListener", "hasListener"].map((n) => native(event, n));
    define(event, "addListener", (fn, ...rest) => {
      if (!wrapped.has(fn)) wrapped.set(fn, wrap(fn));
      add(wrapped.get(fn), ...rest);
    });
    define(event, "removeListener", (fn) => remove(wrapped.get(fn) ?? fn));
    define(event, "hasListener", (fn) => has(wrapped.get(fn) ?? fn));
  };
  const hideHostTab = (event, matches) =>
    wrapEvent(event, (fn) => (message, sender, respond) =>
      fn(message, sender?.tab && matches(sender) ? withoutTab(sender) : sender, respond),
    );
  hideHostTab(chrome.runtime.onMessage, fromPanel);
  if (chrome.runtime.onMessageExternal) hideHostTab(chrome.runtime.onMessageExternal, fromFrameInPanel);
  wrapEvent(chrome.runtime.onConnect, (fn) => (port) => {
    if (port.sender?.tab && fromPanel(port.sender)) define(port, "sender", withoutTab(port.sender));
    return fn(port);
  });

  // --- 2. Side panels in runtime.getContexts() --------------------------------------------

  const getContexts = native(chrome.runtime, "getContexts");
  const extensionPageUrls = async () =>
    typeof document === "undefined"
      ? (await clients.matchAll({ type: "window", includeUncontrolled: true })).map((c) => c.url)
      : chrome.extension.getViews().map((w) => w.location.href);
  override(chrome.runtime, "getContexts", async (filter = {}) => {
    const { contextTypes, documentUrls, ...other } = filter;
    const found = await getContexts(filter);
    if (Object.keys(other).length || (contextTypes && !contextTypes.includes("SIDE_PANEL"))) return found;
    const known = new Set((await getContexts({})).map((c) => c.documentUrl));
    const panels = (await extensionPageUrls()).filter(
      (url) => isPanelUrl(url) && !known.has(url) && (!documentUrls || documentUrls.includes(url)),
    );
    return found.concat(
      panels.map((documentUrl) => ({
        contextType: "SIDE_PANEL",
        contextId: documentUrl,
        documentUrl,
        documentOrigin: new URL(documentUrl).origin,
        frameId: 0,
        tabId: -1,
        windowId: -1,
        incognito: false,
      })),
    );
  });

  // --- 3. Tab groups ----------------------------------------------------------------------
  // Kept in storage.session: shared by worker and pages, gone after a browser restart, like
  // real group ids. The groups are bookkeeping only and are not visible in Vivaldi's tab bar.

  const KEY = "__vivaldiTabGroups";
  const NONE = -1;
  const read = async () => (await chrome.storage.session.get(KEY))[KEY] ?? {};
  const change = (fn) =>
    navigator.locks.request(KEY, async () => {
      const groups = await read();
      const result = await fn(groups);
      for (const id in groups) if (!groups[id].tabIds.length) delete groups[id];
      await chrome.storage.session.set({ [KEY]: groups });
      return result;
    });
  const groupIdOf = (groups, tabId) =>
    Object.values(groups).find((g) => g.tabIds.includes(tabId))?.id ?? NONE;
  const withGroup = (groups, tab) => tab && { ...tab, groupId: groupIdOf(groups, tab.id) };
  const publicGroup = ({ tabIds, ...group }) => group;
  const detach = (groups, tabIds) => {
    for (const g of Object.values(groups)) g.tabIds = g.tabIds.filter((id) => !tabIds.includes(id));
  };
  const existing = (groups, id) => {
    if (!groups[id]) throw new Error(`No group with id: ${id}.`);
    return groups[id];
  };

  override(tabs, "get", async (id) => {
    const tab = await getTab(id);
    return withGroup(await read(), tab);
  });
  override(tabs, "query", async ({ groupId, ...query } = {}) => {
    const list = await queryTabs(query);
    const groups = await read();
    return list.map((t) => withGroup(groups, t)).filter((t) => groupId === undefined || t.groupId === groupId);
  });
  override(tabs, "group", ({ tabIds, groupId, createProperties }) =>
    change(async (groups) => {
      const ids = [tabIds].flat();
      const members = await Promise.all(ids.map((id) => getTab(id))); // rejects for closed tabs, like Chrome
      const id = groupId ?? crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
      if (groupId !== undefined) existing(groups, groupId);
      detach(groups, ids);
      groups[id] ??= {
        id,
        windowId: createProperties?.windowId ?? members[0].windowId,
        title: "",
        color: "grey",
        collapsed: false,
        shared: false,
        tabIds: [],
      };
      groups[id].tabIds.push(...ids);
      return id;
    }),
  );
  override(tabs, "ungroup", (tabIds) => change((groups) => detach(groups, [tabIds].flat())));
  override(tabGroups, "get", async (id) => publicGroup(existing(await read(), id)));
  override(tabGroups, "query", async (query = {}) =>
    Object.values(await read())
      .map(publicGroup)
      .filter((g) => Object.entries(query).every(([k, v]) => g[k] === v)),
  );
  override(tabGroups, "update", (id, { title, color, collapsed }) =>
    change((groups) => {
      const group = existing(groups, id);
      for (const [k, v] of Object.entries({ title, color, collapsed })) if (v !== undefined) group[k] = v;
      return publicGroup(group);
    }),
  );

  // Vivaldi's own onUpdated events, with the emulated groupId on the tab ...
  const updateListeners = new Set();
  const { onUpdated, onRemoved, onReplaced } = tabs;
  const addUpdated = native(onUpdated, "addListener");
  define(onUpdated, "addListener", (fn) => void updateListeners.add(fn));
  define(onUpdated, "removeListener", (fn) => void updateListeners.delete(fn));
  define(onUpdated, "hasListener", (fn) => updateListeners.has(fn));
  const emitUpdated = (...args) => {
    for (const fn of [...updateListeners]) {
      try {
        fn(...args);
      } catch (e) {
        console.error(e);
      }
    }
  };
  addUpdated(async (tabId, info, tab) => emitUpdated(tabId, info, withGroup(await read(), tab)));

  // ... plus the { groupId } events Chrome sends when a tab joins or leaves a group.
  chrome.storage.session.onChanged.addListener(async ({ [KEY]: diff }) => {
    if (!diff) return;
    const [before, after] = [diff.oldValue ?? {}, diff.newValue ?? {}];
    const ids = new Set([before, after].flatMap((g) => Object.values(g).flatMap((x) => x.tabIds)));
    for (const id of ids) {
      const groupId = groupIdOf(after, id);
      if (groupId === groupIdOf(before, id)) continue;
      const tab = await getTab(id).catch(() => null);
      if (tab) emitUpdated(id, { groupId }, { ...tab, groupId });
    }
  });

  // Only the worker cleans up, so each closed or replaced tab is handled once.
  if (typeof document === "undefined") {
    onRemoved.addListener((id) => void change((groups) => detach(groups, [id])));
    onReplaced.addListener((added, removed) =>
      void change((groups) => {
        for (const g of Object.values(groups)) g.tabIds = g.tabIds.map((id) => (id === removed ? added : id));
      }),
    );
  }
})();
