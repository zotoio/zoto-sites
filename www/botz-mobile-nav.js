(function () {
  "use strict";
  if (window.top !== window.self || window.__botzMobileNav) return;
  window.__botzMobileNav = true;
  var mq = window.matchMedia("(max-width: 900px)");
  var button, drawer, backdrop, header, opened = false;

  var css = [
    "#botz-mobile-toggle,#botz-mobile-drawer,#botz-mobile-backdrop,#botz-mobile-extra{display:none}",
    "@media(max-width:900px){",
    "#botz-mobile-toggle{display:inline-flex!important;align-items:center;justify-content:center;flex:0 0 40px;width:40px;height:40px;min-width:40px;padding:0;margin:0;border:1px solid rgba(127,127,127,.45);border-radius:8px;background:transparent;color:inherit;cursor:pointer;position:relative;z-index:2;touch-action:manipulation}",
    "#botz-mobile-toggle svg{display:block;width:22px;height:22px;pointer-events:none}",
    ".botz-mobile-header{display:flex!important;align-items:center;gap:6px;min-width:0;box-sizing:border-box}",
    ".botz-mobile-header>.zs-lockup,.botz-mobile-header>.zs-top-brand{flex:0 1 auto;min-width:0;overflow:hidden}",
    ".botz-mobile-header .zs-lockup{max-width:100%}",
    ".botz-mobile-collapsed{display:none!important}",
    ".zs-topbar .hdr-site-menu{flex:0 0 auto}",
    ".zs-topbar .hdr-scope-wrap{min-width:0;flex:1 1 0;overflow:hidden}",
    ".zs-topbar #global-catalog-select{max-width:100%;min-width:0}",
    ".zs-topbar.botz-mobile-mcp>.zs-top-brand{flex:1 1 auto;min-width:44px;overflow:hidden}",
    ".zs-topbar.botz-mobile-mcp #nav-toggle{flex:0 0 36px;position:relative;z-index:2;touch-action:manipulation}",
    ".botz-mobile-header.site-head h1{order:0;flex:1;min-width:0}",
    ".botz-mobile-header.site-head #botz-mobile-toggle{order:2;color:#fff}",
    ".botz-mobile-header:not(.zs-topbar) #botz-mobile-toggle{margin-left:auto}",
    "#botz-mobile-backdrop.botz-open{display:block;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:10000}",
    "#botz-mobile-drawer.botz-open{display:flex;flex-direction:column;position:fixed;top:0;left:0;bottom:0;width:min(300px,84vw);max-width:100vw;box-sizing:border-box;padding:16px 12px calc(16px + env(safe-area-inset-bottom,0px));overflow-y:auto;overscroll-behavior:contain;z-index:10001;background:var(--zs-color-bg-surface,var(--bg,#11151d));color:var(--zs-color-text-primary,var(--text,#e6edf3));box-shadow:8px 0 24px rgba(0,0,0,.4);font:15px/1.4 system-ui,sans-serif}",
    "#botz-mobile-drawer .botz-drawer-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-weight:600}",
    "#botz-mobile-drawer a,#botz-mobile-drawer .botz-action{display:flex;align-items:center;box-sizing:border-box;width:100%;min-height:44px;padding:10px 12px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;text-decoration:none;font:inherit;cursor:pointer}",
    "#botz-mobile-drawer a[aria-current=page]{font-weight:600;background:rgba(127,127,127,.15)}",
    "#botz-mobile-drawer a:focus-visible,#botz-mobile-drawer button:focus-visible,#botz-mobile-toggle:focus-visible{outline:2px solid currentColor;outline-offset:2px}",
    "#botz-mobile-drawer .botz-drawer-label{margin:16px 12px 4px;font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.06em}",
    "#botz-mobile-drawer #botz-mobile-close{width:40px;height:40px;border:0;border-radius:8px;background:transparent;color:inherit;font-size:24px;cursor:pointer}",
    "#botz-mobile-extra{display:flex;flex-direction:column;gap:4px;margin-top:12px;padding-top:12px;border-top:1px solid rgba(127,127,127,.3)}",
    "#botz-mobile-extra a{padding:10px;color:inherit;text-decoration:none}",
    "body.botz-mobile-locked{overflow:hidden!important}",
    "}"
  ].join("\n");

  function host() {
    return location.hostname.replace(/^www\./, "");
  }
  function isHidden(el) {
    for (var p = el; p && p !== document.body; p = p.parentElement) {
      if (p.hidden || p.hasAttribute("hidden")) return true;
    }
    return false;
  }
  function label(el) {
    var small = el.querySelector && el.querySelector(".s-row > span");
    var text = (small || el).textContent.replace(/\s+/g, " ").trim();
    return text || el.getAttribute("aria-label") || el.getAttribute("title") || "";
  }
  function safeHref(el) {
    var raw = el.getAttribute("href");
    if (raw === null) return null;
    try {
      var u = new URL(raw, location.href);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch (_) { return null; }
  }

  function populate(target, includeSites) {
    target.textContent = "";
    var seen = new Set();
    function add(name, href, original) {
      if (!name) return;
      if (href) {
        href = new URL(href, location.href).href;
        if (seen.has(href)) return;
        seen.add(href);
        var a = document.createElement("a");
        a.href = href;
        a.textContent = name;
        if (original && original.getAttribute("target")) {
          a.target = original.getAttribute("target");
          a.rel = "noopener";
        }
        var u = new URL(href);
        if (u.origin === location.origin && u.pathname === location.pathname && !u.hash) a.setAttribute("aria-current", "page");
        target.appendChild(a);
      } else if (original) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "botz-action";
        b.textContent = name;
        b.addEventListener("click", function () { setOpen(false); original.click(); });
        target.appendChild(b);
      }
    }
    function copy(root) {
      if (!root) return;
      root.querySelectorAll("a[href],button").forEach(function (el) {
        if (isHidden(el) || el.closest(".hdr-site-menu,#hdr-context-pill,.hdr-context-pill,#botz-mobile-extra")) return;
        if (el.tagName === "A") {
          var href = safeHref(el);
          if (href) add(label(el), href, el);
        } else if (root.matches(".zs-topbar > *, .zs-topbar")) {
          add(label(el), null, el);
        }
      });
    }
    var h = host();
    var authNav = document.querySelector(".zs-app .zs-nav");
    if (authNav) copy(authNav);
    if (header) {
      header.querySelectorAll(":scope > nav, :scope .docs-nav-actions").forEach(copy);
      var home = header.querySelector(".zs-lockup,.brand,.brand-link,h1 > a");
      if (home && home.tagName === "A" && safeHref(home)) add("Home", safeHref(home), home);
    }
    if (h === "botz.ai" || (header && header.matches(".site-head"))) {
      add("Latest stories", "/#stage");
      add("More stories", "/#browse");
    }
    if (h === "swarm.botz.ai" || (header && header.matches(".landing-top,.docs-top"))) {
      add("Overview", "/");
      add("Docs", "/docs");
      
    }
    if (h === "evo.botz.ai") {
      add("Overview", "/#overview");
      add("Demo", "/#experiment");
      add("How it works", "/#how");
      add("Roadmap", "/#roadmap");
    }
    if (h === "auth.botz.ai" && !authNav) add("Sign in", "/login");
    if (includeSites) {
      var section = document.createElement("div");
      section.className = "botz-drawer-label";
      section.textContent = "botz.ai sites";
      target.appendChild(section);
      [
        ["botz.ai", "https://botz.ai"],
        ["Botz MCP", "https://mcp.botz.ai"],
        ["MCP Swarm", "https://swarm.botz.ai"],
        ["Analysis", "https://analysis.botz.ai"],
        ["Agent Studio", "https://studio.botz.ai"],
        ["Evo Forge", "https://evo.botz.ai"]
      ].forEach(function (s) { add(s[0], s[1]); });
      if (authNav) add("Sign out", "/sso/logout");
    }
  }

  function setOpen(open, restore) {
    if (!drawer) return;
    opened = Boolean(open && mq.matches);
    if (opened) {
      var content = drawer.querySelector(".botz-drawer-content");
      populate(content, true);
      if (header) header.querySelectorAll("details[open]").forEach(function (d) { d.removeAttribute("open"); });
    }
    drawer.classList.toggle("botz-open", opened);
    backdrop.classList.toggle("botz-open", opened);
    drawer.setAttribute("aria-hidden", String(!opened));
    if (opened) drawer.removeAttribute("inert"); else drawer.setAttribute("inert", "");
    button.setAttribute("aria-expanded", String(opened));
    button.setAttribute("aria-label", opened ? "Close mobile navigation" : "Open mobile navigation");
    document.body.classList.toggle("botz-mobile-locked", opened);
    if (opened) {
      var first = drawer.querySelector("a[href]");
      if (first) first.focus({preventScroll:true});
    } else if (restore) button.focus({preventScroll:true});
  }

  function icon() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    var p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M4 6h16M4 12h16M4 18h16");
    svg.appendChild(p);
    return svg;
  }

  function init() {
    if (!mq.matches || button || document.body.dataset.botzMobileReady) return;
    var h = host();
    if (h === "studio.botz.ai") return;
    // Preserve existing working mobile drawers.
    if (document.querySelector('#zs-nav-toggle,#nav-collapse,#menu[aria-controls="navigation"],button[aria-label="Open navigation"][aria-haspopup="dialog"]')) return;

    var mcpToggle = document.querySelector("#nav-toggle[aria-controls='adm-nav']");
    header = mcpToggle ? mcpToggle.closest(".zs-topbar") : document.querySelector(".zs-topbar,header.site-head,header.landing-top,header.docs-top,body > header,.auth-card > .row,.auth-wrap header,main header");
    // Evo wraps its header content in a bar.
    if (header && header.querySelector(":scope > .wrap.bar")) header = header.querySelector(":scope > .wrap.bar");
    if (!header) {
      if (document.querySelector("main") && (h === "auth.botz.ai" || document.documentElement.dataset.site === "auth")) return;
      if (h !== "auth.botz.ai" && document.documentElement.dataset.site !== "auth") return;
      header = document.querySelector(".auth-wrap > :first-child");
      if (!header) return;
    }

    var style = document.createElement("style");
    style.id = "botz-mobile-nav-style";
    style.textContent = css;
    if ("adoptedStyleSheets" in document && window.CSSStyleSheet) {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } else document.head.appendChild(style);

    document.body.dataset.botzMobileReady = "1";
    if (mcpToggle) {
      if (header) {
        header.classList.add("botz-mobile-mcp");
        var nav = header.querySelector(":scope > nav");
        if (nav) nav.classList.add("botz-mobile-collapsed");
        var sidebar = document.getElementById("adm-nav");
        if (sidebar) {
          var extra = document.createElement("nav");
          extra.id = "botz-mobile-extra";
          extra.setAttribute("aria-label", "MCP pages");
          sidebar.appendChild(extra);
          var refresh = function () {
            extra.textContent = "";
            if (!nav) return;
            nav.querySelectorAll("a[href],button").forEach(function (el) {
              if (isHidden(el)) return;
              var href = el.tagName === "A" ? safeHref(el) : null;
              var item = document.createElement(href ? "a" : "button");
              if (href) item.href = href;
              else {
                if (el.tagName === "A") return;
                item.type = "button";
                item.addEventListener("click", function () { el.click(); });
              }
              item.textContent = label(el);
              extra.appendChild(item);
            });
          };
          refresh();
          mcpToggle.addEventListener("click", refresh);
          extra.addEventListener("click", function (e) {
            if (e.target.closest("a[href]") && document.body.classList.contains("nav-open")) mcpToggle.click();
          });
        }
      }
      return;
    }

    header.classList.add("botz-mobile-header");
    if (header.matches(".zs-topbar")) {
      header.querySelectorAll(":scope > nav").forEach(function (n) { n.classList.add("botz-mobile-collapsed"); });
    }
    if (header.matches(".docs-top")) {
      header.querySelectorAll(":scope > .docs-nav-actions").forEach(function (n) { n.classList.add("botz-mobile-collapsed"); });
    }

    button = document.createElement("button");
    button.type = "button";
    button.id = "botz-mobile-toggle";
    button.setAttribute("aria-controls", "botz-mobile-drawer");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-label", "Open mobile navigation");
    button.appendChild(icon());
    if (header.matches(".zs-topbar")) header.insertBefore(button, header.firstChild);
    else header.appendChild(button);

    backdrop = document.createElement("div");
    backdrop.id = "botz-mobile-backdrop";
    drawer = document.createElement("nav");
    drawer.id = "botz-mobile-drawer";
    drawer.setAttribute("aria-label", "Mobile navigation");
    drawer.setAttribute("aria-hidden", "true");
    drawer.setAttribute("inert", "");
    var top = document.createElement("div");
    top.className = "botz-drawer-head";
    var title = document.createElement("span");
    title.textContent = "Navigation";
    var close = document.createElement("button");
    close.type = "button";
    close.id = "botz-mobile-close";
    close.setAttribute("aria-label", "Close mobile navigation");
    close.textContent = "×";
    top.appendChild(title);
    top.appendChild(close);
    var content = document.createElement("div");
    content.className = "botz-drawer-content";
    drawer.appendChild(top);
    drawer.appendChild(content);
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    button.addEventListener("click", function () { setOpen(!opened, true); });
    close.addEventListener("click", function () { setOpen(false, true); });
    backdrop.addEventListener("click", function () { setOpen(false, true); });
    drawer.addEventListener("click", function (e) {
      if (e.target.closest("a[href]")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (!opened) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false, true);
      } else if (e.key === "Tab") {
        var items = Array.from(drawer.querySelectorAll("a[href],button:not([disabled])"));
        var first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    window.addEventListener("pageshow", function () { if (opened) setOpen(false); });
  }

  function change() {
    if (!mq.matches && opened) setOpen(false);
    if (mq.matches) init();
  }
  function start() {
    init();
    if (mq.addEventListener) mq.addEventListener("change", change);
    else if (mq.addListener) mq.addListener(change);
    window.addEventListener("load", init);
  }
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || !mq.matches) return;
    var swarm = document.getElementById("nav-collapse");
    if (swarm && !document.documentElement.classList.contains("nav-collapsed")) swarm.click();
    var evo = document.querySelector('#menu[aria-controls="navigation"][aria-expanded="true"]');
    if (evo) { evo.click(); evo.focus({preventScroll:true}); }
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
