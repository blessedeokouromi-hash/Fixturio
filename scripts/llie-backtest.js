// LLIE Stage 5: walk-forward validation. For every historical match, fit the
// model only on matches strictly BEFORE it (same competition), predict, and
// grade 1X2 / Over 2.5 / BTTS. Writes data/llie-validation.json. Zero API calls.
const fs = require("fs");
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const RHO = -0.05, K = 3, MAXG = 10;
function pois(l, k) { let p = Math.exp(-l) * Math.pow(l, k); for (let i = 2; i <= k; i++) p /= i; return p; }
function matrix(lh, la) { const m = []; let tot = 0;
  for (let x = 0; x <= MAXG; x++) { m.push([]); for (let y = 0; y <= MAXG; y++) {
    let p = pois(lh, x) * pois(la, y);
    if (x === 0 && y === 0) p *= 1 - lh * la * RHO; else if (x === 0 && y === 1) p *= 1 + lh * RHO;
    else if (x === 1 && y === 0) p *= 1 + la * RHO; else if (x === 1 && y === 1) p *= 1 - RHO;
    p = Math.max(p, 1e-12); m[x].push(p); tot += p; } }
  for (let x = 0; x <= MAXG; x++) for (let y = 0; y <= MAXG; y++) m[x][y] /= tot; return m; }
function probs(m) { let h=0,d=0,a=0,o=0,b=0; for(let x=0;x<=MAXG;x++)for(let y=0;y<=MAXG;y++){const p=m[x][y]; if(x>y)h+=p;else if(x===y)d+=p;else a+=p; if(x+y>2.5)o+=p; if(x>0&&y>0)b+=p;} return {pH:h,pD:d,pA:a,pO25:o,pBttsY:b}; }
function fit(ms) { const n=ms.length; const ag=ms.reduce((s,m)=>s+m[2]+m[3],0)/n, ah=ms.reduce((s,m)=>s+m[2],0)/n, aa=ms.reduce((s,m)=>s+m[3],0)/n, base=ag/2;
  const T={}; for(const [h,a,hs,as] of ms){ for(const [nm,gf,ga] of [[h,hs,as],[a,as,hs]]){ const t=T[norm(nm)]||(T[norm(nm)]={n:0,gf:0,ga:0}); t.n++;t.gf+=gf;t.ga+=ga; } }
  for(const k in T){const t=T[k],w=t.n/(t.n+K); t.att=1+w*((t.gf/t.n)/base-1); t.def=1+w*((t.ga/t.n)/base-1);} return {ah,aa,T}; }

(async () => {
  const reg = JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8"));
  const hist = JSON.parse(fs.readFileSync("data/llie-history.json", "utf8"));
  const perComp = {};
  for (const c of reg.competitions) perComp[c.id] = { n: 0, markets: { "1X2": { n: 0, hits: 0 }, "O2.5": { n: 0, hits: 0 }, "BTTS": { n: 0, hits: 0 } } };
  const dates = Object.keys(hist.days).sort();
  const byComp = {};
  for (const date of dates) for (const cid in hist.days[date]) (byComp[cid] = byComp[cid] || []).push([date, hist.days[date][cid]]);
  for (const cid in byComp) {
    const seen = [];
    for (const [date, arr0] of byComp[cid]) {
      const arr = arr0; if (!arr) continue;
      if (seen.length >= 5) {
        const f = fit(seen);
        for (const [h, a, hs, as] of arr) {
          const th = f.T[norm(h)], ta = f.T[norm(a)];
          if (!th || !ta) continue;
          const lh = Math.min(4.5, Math.max(0.2, f.ah * th.att * ta.def));
          const la = Math.min(4.5, Math.max(0.2, f.aa * ta.att * th.def));
          const P = probs(matrix(lh, la));
          const pc = perComp[cid];
          pc.n++;
          const res = { "1X2": hs > as ? "H" : hs === as ? "D" : "A", "O2.5": hs + as > 2.5, "BTTS": hs > 0 && as > 0 };
          pc.markets["1X2"].n++; if ((hs > as && P.pH >= P.pA) || (as > hs && P.pA >= P.pH) || (hs === as && P.pD >= P.pH)) pc.markets["1X2"].hits++;
          pc.markets["O2.5"].n++; if (res["O2.5"] === (P.pO25 >= 0.5)) pc.markets["O2.5"].hits++;
          pc.markets["BTTS"].n++; if (res["BTTS"] === (P.pBttsY >= 0.5)) pc.markets["BTTS"].hits++;
        }
      }
      seen.push(...arr);
    }
  }
  for (const cid in perComp) for (const mk in perComp[cid].markets) { const m = perComp[cid].markets[mk]; m.acc = m.n ? +(m.hits / m.n).toFixed(3) : null; }
  const overall = { n: 0, markets: {} };
  for (const cid in perComp) { overall.n += perComp[cid].n; for (const mk in perComp[cid].markets) { const m = perComp[cid].markets[mk], o = overall.markets[mk] || (overall.markets[mk] = { n: 0, hits: 0 }); o.n += m.n; o.hits += m.hits; } }
  for (const mk in overall.markets) { const o = overall.markets[mk]; o.acc = o.n ? +(o.hits / o.n).toFixed(3) : null; }
  const out = { generated: new Date().toISOString(), method: "walk-forward: each match graded with a model fitted only on earlier matches of the same competition; competitions need 5+ prior matches", per_comp: perComp, overall };
  fs.writeFileSync("data/llie-validation.json", JSON.stringify(out, null, 1));
  console.log(`LLIE validation: ${overall.n} graded match-predictions; 1X2 ${(overall.markets["1X2"].acc * 100).toFixed(1)}%, O2.5 ${(overall.markets["O2.5"].acc * 100).toFixed(1)}%, BTTS ${(overall.markets["BTTS"].acc * 100).toFixed(1)}%`);
})();
