/**
 * Vanilla helpers for server-rendered botz.ai pages.
 * @example
 *   ZotoSurface.init({ site: 'analysis', colorMode: 'dark' });
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ZotoSurface = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var STORAGE_MODE = "zoto-surface-color-mode";
  var STORAGE_SITE = "zoto-surface-site";
  var SITES = ["analysis", "mcp", "swarm", "studio", "botz", "auth"];

  function setColorMode(mode) {
    if (mode !== "light" && mode !== "dark") return;
    document.documentElement.setAttribute("data-zs-color-mode", mode);
    try {
      localStorage.setItem(STORAGE_MODE, mode);
    } catch (_e) {}
  }

  function setSite(site) {
    if (SITES.indexOf(site) === -1) return;
    document.documentElement.setAttribute("data-site", site);
    try {
      localStorage.setItem(STORAGE_SITE, site);
    } catch (_e) {}
  }

  function init(options) {
    options = options || {};
    var mode =
      options.colorMode ||
      (typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_MODE)) ||
      "dark";
    var site =
      options.site ||
      document.documentElement.getAttribute("data-site") ||
      (typeof localStorage !== "undefined" && localStorage.getItem(STORAGE_SITE)) ||
      "analysis";
    setColorMode(mode === "light" ? "light" : "dark");
    setSite(site);
    bindUserMenus();
    bindSortableTables();
  }

  function bindUserMenus() {
    document.querySelectorAll("[data-zs-user-trigger]").forEach(function (trigger) {
      var menuId = trigger.getAttribute("aria-controls");
      if (!menuId) return;
      var menu = document.getElementById(menuId);
      if (!menu) return;
      trigger.addEventListener("click", function (e) {
        e.preventDefault();
        var open = menu.hasAttribute("hidden");
        menu.toggleAttribute("hidden", !open);
        trigger.setAttribute("aria-expanded", open ? "true" : "false");
      });
    });
    document.addEventListener("click", function (e) {
      if (e.target.closest("[data-zs-user-trigger]") || e.target.closest("[data-zs-user-menu]")) return;
      document.querySelectorAll("[data-zs-user-menu]").forEach(function (menu) {
        menu.setAttribute("hidden", "");
        var id = menu.id;
        var trigger = document.querySelector('[aria-controls="' + id + '"]');
        if (trigger) trigger.setAttribute("aria-expanded", "false");
      });
    });
  }

  function bindSortableTables() {
    document.querySelectorAll("table[data-zs-sortable]").forEach(function (table) {
      var thead = table.tHead;
      if (!thead) return;
      Array.prototype.forEach.call(thead.rows[0].cells, function (th, index) {
        if (th.getAttribute("data-sortable") === "false") return;
        th.style.cursor = "pointer";
        th.setAttribute("aria-sort", "none");
        th.addEventListener("click", function () {
          var tbody = table.tBodies[0];
          var rows = Array.prototype.slice.call(tbody.rows);
          var current = th.getAttribute("aria-sort");
          var dir = current === "ascending" ? "descending" : "ascending";
          Array.prototype.forEach.call(thead.rows[0].cells, function (cell) {
            cell.setAttribute("aria-sort", "none");
          });
          th.setAttribute("aria-sort", dir);
          rows.sort(function (a, b) {
            var av = (a.cells[index] && a.cells[index].textContent) || "";
            var bv = (b.cells[index] && b.cells[index].textContent) || "";
            var cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
            return dir === "ascending" ? cmp : -cmp;
          });
          rows.forEach(function (row) {
            tbody.appendChild(row);
          });
        });
      });
    });
  }

  return {
    init: init,
    setColorMode: setColorMode,
    setSite: setSite,
    sites: SITES,
  };
});
