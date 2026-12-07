(function () {
  var FLAGS = {
    "England":"\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
    "Scotland":"\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
    "Wales":"\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}",
    "Spain":"\u{1F1EA}\u{1F1F8}","Italy":"\u{1F1EE}\u{1F1F9}","Germany":"\u{1F1E9}\u{1F1EA}",
    "France":"\u{1F1EB}\u{1F1F7}","Netherlands":"\u{1F1F3}\u{1F1F1}","Portugal":"\u{1F1F5}\u{1F1F9}",
    "Belgium":"\u{1F1E7}\u{1F1EA}","Turkey":"\u{1F1F9}\u{1F1F7}","Brazil":"\u{1F1E7}\u{1F1F7}",
    "Argentina":"\u{1F1E6}\u{1F1F7}","Mexico":"\u{1F1F2}\u{1F1FD}","USA":"\u{1F1FA}\u{1F1F8}",
    "Nigeria":"\u{1F1F3}\u{1F1EC}","Ghana":"\u{1F1EC}\u{1F1ED}","Egypt":"\u{1F1EA}\u{1F1EC}",
    "Morocco":"\u{1F1F2}\u{1F1E6}","South Africa":"\u{1F1FF}\u{1F1E6}","Kenya":"\u{1F1F0}\u{1F1EA}",
    "Japan":"\u{1F1EF}\u{1F1F5}","South Korea":"\u{1F1F0}\u{1F1F7}","China PR":"\u{1F1E8}\u{1F1F3}",
    "Australia":"\u{1F1E6}\u{1F1FA}","Saudi Arabia":"\u{1F1F8}\u{1F1E6}","Qatar":"\u{1F1F6}\u{1F1F6}",
    "Greece":"\u{1F1EC}\u{1F1F7}","Poland":"\u{1F1F5}\u{1F1F1}","Austria":"\u{1F1E6}\u{1F1F9}",
    "Switzerland":"\u{1F1E8}\u{1F1ED}","Denmark":"\u{1F1E9}\u{1F1F0}","Sweden":"\u{1F1F8}\u{1F1EA}",
    "Norway":"\u{1F1F3}\u{1F1F4}","Russia":"\u{1F1F7}\u{1F1FA}","Ukraine":"\u{1F1FA}\u{1F1E6}",
    "Croatia":"\u{1F1ED}\u{1F1F7}","Serbia":"\u{1F1F7}\u{1F1F8}","Romania":"\u{1F1F7}\u{1F1F4}",
    "Hungary":"\u{1F1ED}\u{1F1FA}","Ireland":"\u{1F1EE}\u{1F1EA}","Colombia":"\u{1F1E8}\u{1F1F2}",
    "Chile":"\u{1F1E8}\u{1F1F1}","Uruguay":"\u{1F1FA}\u{1F1FE}","Indonesia":"\u{1F1EE}\u{1F1E9}",
    "India":"\u{1F1EE}\u{1F1F3}","World":"\u{1F30D}","Europe":"\u{1F30D}"
  };
  // Palette mirrors the app's premium look (theme.css): deep midnight
  // background, charcoal cards, white text, electric lime accents.
  var INK = "#07090D", CARD = "#14181F", GREEN = "#0E1218", TX = "#F2F5F7", MU = "#98A2B0", AMB = "#B7F84A";
  function glow(x, W, top) {
    var g = x.createRadialGradient(W * 0.9, -60, 40, W * 0.9, -60, 640);
    g.addColorStop(0, "rgba(183,248,74,0.14)");
    g.addColorStop(1, "rgba(183,248,74,0)");
    x.fillStyle = g; x.fillRect(0, 0, W, top || 420);
  }

  function hhmm(d) {
    return new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  function flag(c) { return FLAGS[c] || "\u26BD"; }
  window.flagName = flag;
  function rr(x, a, b, w, h, r) {
    x.beginPath();
    x.moveTo(a + r, b);
    x.arcTo(a + w, b, a + w, b + h, r);
    x.arcTo(a + w, b + h, a, b + h, r);
    x.arcTo(a, b + h, a, b, r);
    x.arcTo(a, b, a + w, b, r);
    x.closePath();
  }
  function clip(x, a, b, w, h, r, draw) {
    x.save();
    rr(x, a, b, w, h, r); x.clip();
    draw();
    x.restore();
  }
  function fit(x, text, weight, size, maxW) {
    for (;;) {
      x.font = weight + " " + size + "px Manrope, system-ui, sans-serif";
      if (x.measureText(text).width <= maxW || size <= 20) return;
      size -= 2;
    }
  }

  function draw(rows, dateLine, logoImg) {
    var W = 1080, H = 1920, P = 64;
    var RH = 118, N = Math.min(rows.length, 12);
    var c = document.createElement("canvas");
    c.width = W; c.height = H;
    var x = c.getContext("2d");

    // Background
    x.fillStyle = INK; x.fillRect(0, 0, W, H);

    // Header band, the app's green
    x.fillStyle = GREEN; x.fillRect(0, 0, W, 300);
    x.fillStyle = AMB; x.fillRect(0, 300, W, 6);
    glow(x, W, 306);

    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      clip(x, P, 64, 130, 130, 30, function () { x.drawImage(logoImg, P, 64, 130, 130); });
      x.strokeStyle = "rgba(255,255,255,0.25)"; x.lineWidth = 3;
      rr(x, P, 64, 130, 130, 30); x.stroke();
    } else {
      x.fillStyle = AMB; rr(x, P, 64, 130, 130, 30); x.fill();
      x.fillStyle = GREEN; x.font = "800 84px Manrope, system-ui, sans-serif";
      x.fillText("f", P + 44, 158);
    }
    x.fillStyle = TX;
    x.font = "800 62px Manrope, system-ui, sans-serif";
    x.textBaseline = "top";
    x.fillText("Fixturio", P + 170, 78);
    x.fillStyle = "rgba(232,237,247,0.75)";
    x.font = "600 32px Manrope, system-ui, sans-serif";
    x.fillText(dateLine, P + 172, 152);
    x.fillStyle = AMB;
    x.font = "700 30px Manrope, system-ui, sans-serif";
    x.fillText("Today's top " + N + " picks", P + 172, 200);
    x.fillStyle = "rgba(232,237,247,0.6)";
    x.font = "500 24px Manrope, system-ui, sans-serif";
    x.fillText("Confidence from odds and form", P + 174, 246);

    var y = 348;
    rows.slice(0, N).forEach(function (p, i) {
      var bh = RH - 12;
      x.fillStyle = CARD; rr(x, P, y, W - P * 2, bh, 18); x.fill();

      // Rank badge
      x.fillStyle = AMB;
      x.beginPath(); x.arc(P + 44, y + bh / 2, 24, 0, Math.PI * 2); x.fill();
      x.fillStyle = INK; x.font = "800 27px Manrope, system-ui, sans-serif";
      x.textAlign = "center"; x.textBaseline = "middle";
      x.fillText(String(i + 1), P + 44, y + bh / 2 + 1);
      x.textAlign = "left"; x.textBaseline = "top";

      var lx = P + 92, maxW = W - P * 2 - lx - 170;
      x.fillStyle = TX; x.font = "800 33px Manrope, system-ui, sans-serif";
      fit(x, p.match, "800", 33, maxW);
      x.fillText(p.match, lx, y + 14);
      x.fillStyle = AMB; x.font = "700 27px Manrope, system-ui, sans-serif";
      fit(x, p.market, "700", 27, maxW);
      x.fillText(p.market, lx, y + 52);
      x.fillStyle = MU; x.font = "600 23px Manrope, system-ui, sans-serif";
      var lg = flag(p.country) + " " + p.league + (p.country ? " \u00B7 " + p.country : "") + " \u00B7 " + hhmm(p.kickoff);
      fit(x, lg, "600", 23, maxW);
      x.fillText(lg, lx, y + 84);

      // Confidence on the right: percentage plus a bar
      x.fillStyle = TX; x.font = "800 44px Manrope, system-ui, sans-serif";
      x.textAlign = "right"; x.textBaseline = "top";
      x.fillText(p.probability + "%", W - P - 24, y + 16);
      var bw = 150, bx = W - P - 24 - bw, by = y + 72;
      x.fillStyle = "rgba(139,152,180,0.35)"; rr(x, bx, by, bw, 10, 5); x.fill();
      x.fillStyle = p.probability >= 75 ? AMB : "#16A66A";
      rr(x, bx, by, Math.max(14, bw * p.probability / 100), 10, 5); x.fill();
      x.textAlign = "left"; x.textBaseline = "top";
      y += RH;
    });

    // Footer
    var fy = 1808;
    x.fillStyle = MU; x.font = "500 24px Manrope, system-ui, sans-serif";
    x.fillText("18+ only. Predictions are estimates, not guarantees.", P, fy);
    x.fillStyle = AMB; x.font = "800 40px Manrope, system-ui, sans-serif";
    x.fillText("fixturio.vercel.app", P, fy + 44);
    return c;
  }

  function toast(msg) {
    var t = document.createElement("div");
    t.textContent = msg;
    t.style.cssText = "position:fixed;left:50%;bottom:84px;transform:translateX(-50%);background:#0B1220;color:#E8EDF7;font:700 14px Manrope,system-ui,sans-serif;padding:12px 18px;border-radius:999px;box-shadow:0 6px 24px rgba(0,0,0,.35);z-index:99999";
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }

  function shareImage() {
    if (typeof picks === "undefined" || !picks || !picks.length) { toast("Picks are still loading. Try again in a moment."); return; }
    var ready = document.fonts && document.fonts.load
      ? document.fonts.load("800 40px Manrope").catch(function () {})
      : Promise.resolve();
    ready.then(function () {
      var logo = new Image();
      var load = new Promise(function (res) { logo.onload = logo.onerror = res; });
      logo.src = "/logo.png?v=2";
      load.then(function () {
        var dateLine = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
        var c = draw(picks, dateLine, logo);
        c.toBlob(function (b) {
          if (!b) return;
          var f = null;
          try { f = new File([b], "fixturio-today.png", { type: "image/png" }); } catch (e) {}
          var save = function () {
            var a = document.createElement("a");
            a.href = URL.createObjectURL(b);
            a.download = "fixturio-today.png";
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
            toast("Image saved. Check your downloads or gallery.");
          };
          if (f && navigator.canShare && navigator.canShare({ files: [f] })) {
            navigator.share({ files: [f], title: "Fixturio", text: "Today's football picks" }).then(function () {
              toast("Shared. Nice one.");
            }).catch(function () {
              // Share cancelled: save the file instead, which is what the
              // "tap again" toast always promised but never actually did.
              save();
            });
            return;
          }
          save();
        }, "image/png");
      });
    });
  }
  window.shareImage = shareImage;

  function drawBB(rows, dateLine, logoImg) {
    var W = 1080, H = 1920, P = 64;
    var RH = 118, N = Math.min(rows.length, 12);
    var c = document.createElement("canvas");
    c.width = W; c.height = H;
    var x = c.getContext("2d");
    x.fillStyle = INK; x.fillRect(0, 0, W, H);
    x.fillStyle = GREEN; x.fillRect(0, 0, W, 300);
    x.fillStyle = AMB; x.fillRect(0, 300, W, 6);
    glow(x, W, 306);
    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      clip(x, P, 64, 130, 130, 30, function () { x.drawImage(logoImg, P, 64, 130, 130); });
      x.strokeStyle = "rgba(255,255,255,0.25)"; x.lineWidth = 3;
      rr(x, P, 64, 130, 130, 30); x.stroke();
    } else {
      x.fillStyle = AMB; rr(x, P, 64, 130, 130, 30); x.fill();
      x.fillStyle = GREEN; x.font = "800 84px Manrope, system-ui, sans-serif";
      x.fillText("f", P + 44, 158);
    }
    x.fillStyle = TX;
    x.font = "800 62px Manrope, system-ui, sans-serif";
    x.textBaseline = "top";
    x.fillText("Fixturio", P + 170, 78);
    x.fillStyle = "rgba(232,237,247,0.75)";
    x.font = "600 32px Manrope, system-ui, sans-serif";
    x.fillText(dateLine, P + 172, 152);
    x.fillStyle = AMB;
    x.font = "700 30px Manrope, system-ui, sans-serif";
    x.fillText("\u{1F3C0} Basketball, today's top " + N + " picks", P + 172, 200);
    x.fillStyle = "rgba(232,237,247,0.6)";
    x.font = "500 24px Manrope, system-ui, sans-serif";
    x.fillText("Based on bookmaker odds, not guarantees", P + 174, 246);

    var y = 348;
    rows.slice(0, N).forEach(function (p, i) {
      var bh = RH - 12;
      x.fillStyle = CARD; rr(x, P, y, W - P * 2, bh, 18); x.fill();
      x.fillStyle = AMB;
      x.beginPath(); x.arc(P + 44, y + bh / 2, 24, 0, Math.PI * 2); x.fill();
      x.fillStyle = INK; x.font = "800 27px Manrope, system-ui, sans-serif";
      x.textAlign = "center"; x.textBaseline = "middle";
      x.fillText(String(i + 1), P + 44, y + bh / 2 + 1);
      x.textAlign = "left"; x.textBaseline = "top";

      var lx = P + 92, maxW = W - P * 2 - lx - 170;
      x.fillStyle = TX; x.font = "800 33px Manrope, system-ui, sans-serif";
      fit(x, p.match, "800", 33, maxW);
      x.fillText(p.match, lx, y + 14);
      var mk = (p.market ? p.market + " \u00B7 @" + p.odd : "@" + p.odd);
      x.fillStyle = AMB; x.font = "700 27px Manrope, system-ui, sans-serif";
      fit(x, mk, "700", 27, maxW);
      x.fillText(mk, lx, y + 52);
      var lg = "\u{1F3C0} " + p.league + (p.time ? " \u00B7 " + p.time : "");
      x.fillStyle = MU; x.font = "600 23px Manrope, system-ui, sans-serif";
      fit(x, lg, "600", 23, maxW);
      x.fillText(lg, lx, y + 84);

      x.fillStyle = TX; x.font = "800 44px Manrope, system-ui, sans-serif";
      x.textAlign = "right"; x.textBaseline = "top";
      x.fillText(p.probability + "%", W - P - 24, y + 16);
      var bw = 150, bx = W - P - 24 - bw, by = y + 72;
      x.fillStyle = "rgba(139,152,180,0.35)"; rr(x, bx, by, bw, 10, 5); x.fill();
      x.fillStyle = p.probability >= 75 ? AMB : "#16A66A";
      rr(x, bx, by, Math.max(14, bw * p.probability / 100), 10, 5); x.fill();
      x.textAlign = "left"; x.textBaseline = "top";
      y += RH;
    });

    var fy = 1808;
    x.fillStyle = MU; x.font = "500 24px Manrope, system-ui, sans-serif";
    x.fillText("18+ only. Predictions are estimates, not guarantees.", P, fy);
    x.fillStyle = AMB; x.font = "800 40px Manrope, system-ui, sans-serif";
    x.fillText("fixturio.vercel.app", P, fy + 44);
    return c;
  }

  function saveOrShare(c, filename, text, okMsg) {
    c.toBlob(function (b) {
      if (!b) return;
      var f = null;
      try { f = new File([b], filename, { type: "image/png" }); } catch (e) {}
      var save = function () {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(b);
        a.download = filename;
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        toast("Image saved. Check your downloads or gallery.");
      };
      if (f && navigator.canShare && navigator.canShare({ files: [f] })) {
        navigator.share({ files: [f], title: "Fixturio", text: text }).then(function () {
          toast(okMsg);
        }).catch(function () {
          // Share cancelled: save the file instead, which is what the
          // "tap again" toast always promised but never actually did.
          save();
        });
        return;
      }
      save();
    }, "image/png");
  }

  function shareImageBB() {
    var d = window.bbData;
    if (!d || !d.picks || !d.picks.length) { toast("Basketball picks are still loading. Try again in a moment."); return; }
    var ready = document.fonts && document.fonts.load
      ? document.fonts.load("800 40px Manrope").catch(function () {})
      : Promise.resolve();
    ready.then(function () {
      var logo = new Image();
      var load = new Promise(function (res) { logo.onload = logo.onerror = res; });
      logo.src = "/logo.png?v=2";
      load.then(function () {
        var dateLine = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
        saveOrShare(drawBB(d.picks, dateLine, logo), "fixturio-basketball.png", "Today's basketball picks", "Shared. Nice one.");
      });
    });
  }
  window.shareImageBB = shareImageBB;

  function drawSlip(items, dateLine, logoImg, title, name) {
    var W = 1080, H = 1920, P = 56;
    var list = (items || []).slice(0, 20);
    var c = document.createElement("canvas"); c.width = W; c.height = H;
    var x = c.getContext("2d");
    x.textBaseline = "top"; x.textAlign = "left";
    x.fillStyle = INK; x.fillRect(0, 0, W, H);
    x.fillStyle = GREEN; x.fillRect(0, 0, W, 240);
    x.fillStyle = AMB; x.fillRect(0, 240, W, 6);
    glow(x, W, 246);
    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      clip(x, P, 52, 110, 110, 26, function () { x.drawImage(logoImg, P, 52, 110, 110); });
      x.strokeStyle = "rgba(255,255,255,0.25)"; x.lineWidth = 3;
      rr(x, P, 52, 110, 110, 26); x.stroke();
    } else {
      x.fillStyle = AMB; rr(x, P, 52, 110, 110, 26); x.fill();
      x.fillStyle = GREEN; x.font = "800 70px Manrope, system-ui, sans-serif";
      x.fillText("f", P + 37, 76);
    }
    x.fillStyle = TX; x.font = "800 56px Manrope, system-ui, sans-serif";
    x.fillText("Fixturio", P + 140, 60);
    x.fillStyle = "rgba(232,237,247,0.75)"; x.font = "600 27px Manrope, system-ui, sans-serif";
    x.fillText(dateLine || "", P + 142, 126);
    x.fillStyle = AMB; x.font = "700 28px Manrope, system-ui, sans-serif";
    x.fillText(title || ("My slip \u00B7 " + list.length + (list.length === 1 ? " game" : " games")), P + 142, 168);
    if (name) {
      x.fillStyle = TX; x.font = "600 26px Manrope, system-ui, sans-serif";
      x.fillText("Slip by " + name, P + 142, 202);
    }
    var top = 288, bottom = 1688;
    if (list.length) {
      var RH = Math.max(66, Math.min(96, Math.floor((bottom - top) / list.length)));
      var y = top;
      list.forEach(function (it, i) {
        var bh = RH - 6;
        var dy = Math.floor(Math.max(0, bh - 62) / 2);
        x.fillStyle = CARD; rr(x, P, y, W - P * 2, bh, 14); x.fill();
        x.fillStyle = AMB; x.beginPath(); x.arc(P + 36, y + bh / 2, 20, 0, Math.PI * 2); x.fill();
        x.fillStyle = INK; x.font = "800 23px Manrope, system-ui, sans-serif";
        x.textAlign = "center"; x.textBaseline = "middle";
        x.fillText(String(i + 1), P + 36, y + bh / 2 + 1);
        x.textAlign = "left"; x.textBaseline = "top";
        var lx = P + 74, maxW = W - P * 2 - lx - 150;
        x.fillStyle = TX; x.font = "800 28px Manrope, system-ui, sans-serif";
        fit(x, it.match, "800", 28, maxW); x.fillText(it.match, lx, y + 6 + dy);
        var mktW = Math.floor(maxW * 0.55);
        x.fillStyle = AMB; x.font = "700 22px Manrope, system-ui, sans-serif";
        fit(x, it.mkt, "700", 22, mktW); x.fillText(it.mkt, lx, y + 40 + dy);
        var x2 = lx + x.measureText(it.mkt).width + 16;
        var avail = W - P - 150 - x2;
        if (avail > 70) {
          var lg = flag(it.country) + " " + (it.league || "") + " \u00B7 " + hhmm(it.ko);
          x.fillStyle = MU; x.font = "600 20px Manrope, system-ui, sans-serif";
          fit(x, lg, "600", 20, avail); x.fillText(lg, x2, y + 42 + dy);
        }
        x.fillStyle = TX; x.font = "800 34px Manrope, system-ui, sans-serif";
        x.textAlign = "right"; x.textBaseline = "top";
        x.fillText(it.p + "%", W - P - 10, y + 4 + dy);
        var bw = 110, bx = W - P - 10 - bw, by = y + 42 + dy;
        x.fillStyle = "rgba(139,152,180,0.35)"; rr(x, bx, by, bw, 8, 4); x.fill();
        x.fillStyle = it.p >= 70 ? AMB : "#16A66A";
        rr(x, bx, by, Math.max(10, bw * it.p / 100), 8, 4); x.fill();
        x.textAlign = "left"; x.textBaseline = "top";
        y += RH;
      });
    }
    var chance = 1, oddKnown = list.length > 0, cum = 1;
    list.forEach(function (it) {
      chance *= (it.p || 0) / 100;
      var o = parseFloat(it.odd);
      if (!o || isNaN(o)) oddKnown = false; else cum *= o;
    });
    x.fillStyle = AMB; x.font = "800 36px Manrope, system-ui, sans-serif";
    x.fillText("Combined chance ~" + (list.length ? (chance >= 0.01 ? Math.round(chance * 100) + "%" : "<1%") : "\u2014") + (oddKnown ? "  \u00B7  odds " + cum.toFixed(2) : ""), P, 1726);
    x.fillStyle = MU; x.font = "500 21px Manrope, system-ui, sans-serif";
    x.fillText("18+ only. Estimates, not guarantees.", P, 1782);
    x.fillStyle = AMB; x.font = "800 40px Manrope, system-ui, sans-serif";
    x.fillText("fixturio.vercel.app", P, 1830);
    return c;
  }

  function shareSlip(items, text, title) {
    if (!items || !items.length) { toast("Nothing to share yet. Add a pick first."); return; }
    var name = "";
    try { name = (localStorage.getItem("fx_name") || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 24); } catch (e) {}
    var ready = document.fonts && document.fonts.load
      ? document.fonts.load("800 40px Manrope").catch(function () {})
      : Promise.resolve();
    ready.then(function () {
      var logo = new Image();
      var load = new Promise(function (res) { logo.onload = logo.onerror = res; });
      logo.src = "/logo.png?v=2";
      load.then(function () {
        var dateLine = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
        var c = drawSlip(items, dateLine, logo, title, name);
        saveOrShare(c, "fixturio-slip.png", text || "My football picks", "Slip image ready. Nice one.");
      });
    });
  }

  function pillY(x, txt, px, py, good) {
    var w = Math.max(56, x.measureText(txt).width + 28);
    x.fillStyle = good ? "rgba(76,175,125,0.22)" : "rgba(228,0,43,0.18)";
    rr(x, px - w, py, w, 40, 20); x.fill();
    x.fillStyle = good ? "#16A66A" : "#E4002B";
    x.fillText(txt, px - w + 14, py + 9);
  }

  function drawYesterday(o, logoImg) {
    var W = 1080, H = 1350, P = 56;
    var c = document.createElement("canvas"); c.width = W; c.height = H;
    var x = c.getContext("2d");
    x.textBaseline = "top"; x.textAlign = "left";
    x.fillStyle = INK; x.fillRect(0, 0, W, H);
    glow(x, W, 360);
    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      clip(x, P, 40, 110, 110, 26, function () { x.drawImage(logoImg, P, 40, 110, 110); });
      x.strokeStyle = "rgba(255,255,255,0.25)"; x.lineWidth = 3;
      rr(x, P, 40, 110, 110, 26); x.stroke();
    } else {
      x.fillStyle = AMB; rr(x, P, 40, 110, 110, 26); x.fill();
      x.fillStyle = GREEN; x.font = "800 70px Manrope, system-ui, sans-serif";
      x.fillText("f", P + 37, 64);
    }
    x.fillStyle = TX; x.font = "800 56px Manrope, system-ui, sans-serif";
    x.fillText("Fixturio", P + 140, 48);
    x.fillStyle = MU; x.font = "600 27px Manrope, system-ui, sans-serif";
    x.fillText(o.dateLine || "", P + 142, 114);
    x.fillStyle = TX; x.font = "800 66px Manrope, system-ui, sans-serif";
    x.fillText("Yesterday's record", P, 200);
    x.fillStyle = MU; x.font = "600 27px Manrope, system-ui, sans-serif";
    x.fillText("Our featured picks, graded after full time. Nothing hidden.", P, 282);
    var d = o.day || {}, t = o.t || {};
    var won = d.won || 0, lost = d.lost || 0, n = won + lost;
    var cw = Math.floor((W - P * 2 - 16) / 2);
    x.fillStyle = CARD; rr(x, P, 348, cw, 150, 18); x.fill();
    x.fillStyle = AMB; x.font = "800 50px Manrope, system-ui, sans-serif";
    x.fillText(won + " won / " + lost + " lost", P + 24, 374);
    x.fillStyle = MU; x.font = "600 22px Manrope, system-ui, sans-serif";
    x.fillText(n ? "yesterday's featured picks (" + n + " graded)" : "no featured picks graded that day", P + 24, 448);
    var rate30 = t.d30 && (t.d30.won + t.d30.lost) ? Math.round(100 * t.d30.won / (t.d30.won + t.d30.lost)) + "%" : "\u2014";
    x.fillStyle = CARD; rr(x, P + cw + 16, 348, cw, 150, 18); x.fill();
    x.fillStyle = "#16A66A"; x.font = "800 50px Manrope, system-ui, sans-serif";
    x.fillText(rate30, P + cw + 40, 374);
    x.fillStyle = MU; x.font = "600 22px Manrope, system-ui, sans-serif";
    x.fillText("last 30 days \u00B7 " + (t.d30 ? (t.d30.won + " of " + (t.d30.won + t.d30.lost) + " picks") : "no data"), P + cw + 40, 448);
    var rows = (d.picks || []).slice(0, 5);
    var top = 528, RH = 92;
    rows.forEach(function (p, i) {
      var y = top + i * (RH + 8);
      x.fillStyle = CARD; rr(x, P, y, W - P * 2, RH, 14); x.fill();
      x.fillStyle = TX; x.font = "800 28px Manrope, system-ui, sans-serif";
      var mw = W - P * 2 - 240;
      fit(x, p.match, "800", 28, mw); x.fillText(p.match, P + 24, y + 12);
      var mk = (p.market || "") + (p.probability ? "  \u00B7  " + p.probability + "%" : "");
      x.fillStyle = AMB; x.font = "700 22px Manrope, system-ui, sans-serif";
      fit(x, mk, "700", 22, mw); x.fillText(mk, P + 24, y + 50);
      x.font = "800 24px Manrope, system-ui, sans-serif";
      pillY(x, (p.result === "won" ? "W" : "L") + (p.score ? " " + p.score : ""), W - P - 16, y + 26, p.result === "won");
    });
    var accaY = top + Math.min(5, Math.max(1, rows.length)) * (RH + 8) + 8;
    if (o.acca && o.acca.result) {
      var a = o.acca, ap = null;
      try { var pv = a.prob / Math.pow(100, a.legs || 2) * 100; if (pv > 0 && pv <= 100) ap = Math.round(pv) + "%"; } catch (e) {}
      x.fillStyle = CARD; rr(x, P, accaY, W - P * 2, RH, 14); x.fill();
      x.fillStyle = TX; x.font = "800 28px Manrope, system-ui, sans-serif";
      x.fillText("Daily accumulator \u00B7 " + (a.legs || 2) + " legs", P + 24, accaY + 12);
      x.fillStyle = MU; x.font = "600 22px Manrope, system-ui, sans-serif";
      x.fillText("the ready-made slip we post each day" + (ap ? " \u00B7 our model's chance: " + ap : ""), P + 24, accaY + 50);
      x.font = "800 24px Manrope, system-ui, sans-serif";
      pillY(x, a.result === "won" ? "Won" : a.result === "lost" ? "Lost" : String(a.result), W - P - 16, accaY + 26, a.result === "won");
      accaY += RH + 8;
    }
    var fy = Math.max(accaY + 18, 1130);
    x.fillStyle = MU; x.font = "600 24px Manrope, system-ui, sans-serif";
    x.fillText("Tracked every day since " + (o.sinceLine || "\u2014") + " \u00B7 " + (t.days || "?") + " days, every result kept", P, fy);
    x.fillStyle = MU; x.font = "500 21px Manrope, system-ui, sans-serif";
    x.fillText("18+ only. Estimates, not guarantees.", P, fy + 44);
    x.fillStyle = AMB; x.font = "800 40px Manrope, system-ui, sans-serif";
    x.fillText("fixturio.vercel.app", P, fy + 96);
    return c;
  }

  function shareYesterday(text) {
    var o = window.yesterdayData;
    if (!o || !o.day) { toast("No graded results for yesterday yet. Check back after tonight's update."); return; }
    var ready = document.fonts && document.fonts.load
      ? document.fonts.load("800 40px Manrope").catch(function () {})
      : Promise.resolve();
    ready.then(function () {
      var logo = new Image();
      var load = new Promise(function (res) { logo.onload = logo.onerror = res; });
      logo.src = "/logo.png?v=2";
      load.then(function () {
        var c = drawYesterday(o, logo);
        saveOrShare(c, "fixturio-yesterday.png", text || "Yesterday's football picks, graded honestly", "Card ready. Nice one.");
      });
    });
  }
  window.shareYesterday = shareYesterday;
  window.drawYesterdayCard = drawYesterday;

  window.shareSlip = shareSlip;
})();
