(function () {
  /* share.js also injects this file; make the second copy exit quietly. */
  if (document.getElementById("themeBtn")) return;
  var KEY = "fx-theme-v2", root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  var sys = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  var theme = saved || "dark"; /* Premium midnight platform: dark by default, visitors can switch to light */
  try { var q = new URLSearchParams(location.search).get("theme"); if (q === "dark" || q === "light") theme = q; } catch (e) {}
  var ICON = {
    dark: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    light: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>'
  };
  var btn = document.createElement("button");
  btn.id = "themeBtn";
  btn.type = "button";
  btn.setAttribute("aria-label", "Switch between light and dark mode");
  function meta(t) {
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", t === "dark" ? "#0C1626" : "#F2F5FA");
  }
  function set(t, store) {
    theme = t;
    root.setAttribute("data-theme", t);
    if (store) { try { localStorage.setItem(KEY, t); } catch (e) {} }
    btn.innerHTML = ICON[t];
    btn.setAttribute("aria-pressed", t === "dark" ? "true" : "false");
    meta(t);
  }
  btn.onclick = function () { set(theme === "dark" ? "light" : "dark", true); };
  set(theme, false);
  (document.body || root).appendChild(btn);
})();

/* Self-heal stale copies: an old service worker left over from the previous
   ad setup can keep serving an outdated page even after deploys. Drop any
   worker not registered from /sw.js, and if this page is older than one this
   browser has seen before (or carries no build marker at all), clear
everything and reload once. */
(function () {
  try {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.getRegistrations().then(function (rs) {
      (rs || []).forEach(function (r) {
        try { if (!/\/sw\.js(\?|$)/.test(r.scriptURL)) r.unregister(); } catch (e) {}
      });
    }).catch(function () {});
    var m = document.querySelector('meta[name="fx-build"]');
    var b = m ? (m.getAttribute("content") || "") : "";
    var seen = null;
    try { seen = localStorage.getItem("fx_build"); } catch (e) {}
    if (b && !seen) { try { localStorage.setItem("fx_build", b); } catch (e) {} return; }
    if (b && seen && b >= seen) { try { if (b > seen) localStorage.setItem("fx_build", b); } catch (e) {} return; }
    /* No build marker at all means a copy from before markers existed: just as stale. */
    var once = false;
    try { once = sessionStorage.getItem("fx_swreload") === "1"; } catch (e) {}
    if (once) return;
    try { sessionStorage.setItem("fx_swreload", "1"); } catch (e) {}
    navigator.serviceWorker.getRegistrations().then(function (rs2) {
      return Promise.all((rs2 || []).map(function (r) {
        try { return r.unregister().catch(function () {}); } catch (e) { return Promise.resolve(); }
      }));
    }).then(function () {
      var clr = (window.caches && caches.keys) ? caches.keys().then(function (ks) {
        return Promise.all((ks || []).map(function (k) {
          try { return caches.delete(k).catch(function () {}); } catch (e) { return Promise.resolve(); }
        }));
      }).catch(function () {}) : Promise.resolve();
      return clr;
    }).then(function () {
      try { location.reload(); } catch (e) {}
    }).catch(function () {});
  } catch (e) {}
})();

/* Dead image fallback: any <img> that fails to load (a YouTube thumb for a
   pulled live stream, an avatar, a badge) swaps to a quiet placeholder
   instead of the browser's broken-image icon. Capture phase so it sees
   every image on the page, including ones added later by scripts. */
(function () {
  var PH = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="100%" height="100%" fill="#101B29"/><text x="50%" y="54%" font-size="52" text-anchor="middle" dominant-baseline="middle">\u26BD</text></svg>');
  document.addEventListener("error", function (e) {
    var t = e.target;
    if (!t || t.tagName !== "IMG" || t.dataset.fxPh) return;
    t.dataset.fxPh = "1";
    t.src = PH;
  }, true);
})();
