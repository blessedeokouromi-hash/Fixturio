// Universal-engine overlay: adds the engine's calibrated best pick to any
// match card that links to /match.html?id=<fixture id>. Additive only.
(function () {
  var esc = s => String(s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  var UPP = null;
  function decorate() {
    if (!UPP) return;
    var links = document.querySelectorAll('a[href*="match.html?id="]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (a.classList.contains("pk") || a.classList.contains("row")) continue; /* picks.html and today-predictions rows already show market, probability and confidence chips */
      if (a.querySelector(".upl")) continue;
      var m = /[?&]id=(\d+)/.exec(a.getAttribute("href") || "");
      if (!m) continue;
      var p = UPP[m[1]];
      if (!p || !p.best) continue;
      var b = p.best, c = b.confidence || {};
      var d = document.createElement("div");
      d.className = "upl";
      d.style.cssText = "font-size:12px;margin-top:4px;color:#666";
      d.innerHTML = "<b style='color:#111'>Engine pick: " + esc(b.sel) + "</b> · " +
        Math.round((b.p_adj != null ? b.p_adj : b.p) * 100) + "% calibrated · " + esc(c.label || "") +
        (c.validated_n ? " (validated on " + c.validated_n + " matches)" : "");
      a.appendChild(d);
    }
  }
  fetch("/data/universal-preds.json?v=" + Date.now()).then(r => r.ok ? r.json() : null).then(function (j) {
    if (!j || !j.picks) return;
    UPP = j.picks;
    decorate();
    new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true });
  }).catch(function () {});
})();
