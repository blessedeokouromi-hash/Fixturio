// Shared bottom tab bar: the homepage's phone menu, injected on every other
// page. The CSS hides it on desktop, so wide screens keep the top pills.
(function(){
  var items=[["/standings.html","Standings"],["/news.html","News"],["/video.html","Video"],["/tools.html","Tools"],["/community.html","Community"],["/profile.html","Profile"],["/builder.html","Builder"],["/betcode.html","Codes"],["/wallet.html","Wallet"],["/info.html","About"],["/auth.html","Sign in"]];
  var home=(location.pathname.replace(/index\.html$/,"").replace(/\/+$/,"")||"/")==="/";
  /* On the homepage Video and Codes already sit in the quick-links row (and Codes in the tab bar), so the menu skips them there. */
  var more=items.filter(function(it){return !(home&&(it[0]==="/video.html"||it[0]==="/betcode.html"));}).map(function(it){return '<a href="'+it[0]+'">'+it[1]+"</a>";}).join("").replace('<a href="/auth.html">Sign in</a>','<a id="fxMoreAuth" href="/auth.html">Sign in</a>')+'<div class="mrow"><button id="moreTz" type="button" onclick="tzMore()"><span class="mlab">Kickoff times</span><span class="mval" id="moreTzVal">Auto</span></button><button id="moreTheme" type="button" onclick="themeMore()"><span class="mlab">Theme</span><span class="mval" id="moreThemeVal">Dark</span></button></div>';
  var tabs = [
    {href:"/", label:"Home", icon:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6l4.2 3-1.6 4.9H9.4l-1.6-4.9z"/>'},
    {href:"/live.html", label:"Football", icon:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/><path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4"/>'},
    {href:"/picks.html", label:"Top 10", icon:'<path d="M7 4h10v4.6a5 5 0 0 1-10 0z"/><path d="M7 5H4.4a2.9 2.9 0 0 0 3 3.8M17 5h2.6a2.9 2.9 0 0 1-3 3.8"/><path d="M12 13.6V18M9.5 20.5h5"/>'},
    {href:"/basketball.html", label:"Basketball", icon:'<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3.4 2.4 3.4 14.6 0 17M12 3.5c-3.4 2.4-3.4 14.6 0 17"/>'},
    {href:"/betcode.html", label:"Codes", icon:'<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>'}
  ];
  var here = location.pathname.replace(/index\.html$/,"").replace(/\/+$/,"") || "/";
  var style = document.createElement("style");
  style.textContent = ".tabbar{position:fixed;left:0;right:0;bottom:0;z-index:80;display:none;background:var(--s1);border-top:1px solid var(--line);padding:4px 6px calc(6px + env(safe-area-inset-bottom))}\n.tbi{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:7px 2px 5px;font-size:11px;font-weight:800;color:var(--mu);text-decoration:none;border:0;appearance:none;-webkit-appearance:none;background:var(--s1);font-family:inherit}\n.tbi svg{width:22px;height:22px;display:block;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n.tbi.on{color:var(--amb)}\n.morelist{position:fixed;left:0;right:0;bottom:58px;z-index:79;display:none;background:var(--s1);border-top:1px solid var(--line);padding:10px 14px;grid-template-columns:repeat(3,1fr);gap:8px}\n.morelist.open{display:grid}\n.morelist a{padding:10px;border:1px solid var(--line);border-radius:10px;font-weight:700;font-size:13px;color:var(--tx);text-decoration:none;text-align:center}\n.mrow{grid-column:1/-1;display:flex;gap:8px}\n.mrow button{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--s1);font-family:inherit}\n.mrow .mlab{font-size:9.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--mu)}\n.mrow .mval{font-size:13px;font-weight:800;color:var(--tx)}\n@media (max-width:767px){nav.tabs,nav.tabsx{display:none}.tabbar{display:flex}body{padding-bottom:72px}#themeBtn,#fxtzToggle{display:none!important}}";
  document.head.appendChild(style);
  var sheet = document.createElement("div");
  sheet.className = "morelist"; sheet.id = "morelist"; sheet.innerHTML = more;
  var bar = document.createElement("nav");
  bar.className = "tabbar"; bar.setAttribute("aria-label","Main");
  var hit = false;
  bar.innerHTML = tabs.map(function(t){
    var on = t.href === here ? " on" : ""; if(on) hit = true;
    return '<a class="tbi'+on+'" href="'+t.href+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+t.icon+'</svg>'+t.label+'</a>';
  }).join("") + '<button class="tbi'+(hit?"":" on")+'" type="button" onclick="moreTgl()"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/></svg>More</button>';
  window.moreTgl = function(){var m=document.getElementById("morelist");if(!m)return;var t1=document.getElementById("moreTz");var tv=document.getElementById("moreTzVal");if(tv)tv.textContent=(window.FXTZ&&FXTZ.mode&&FXTZ.mode()==="wat")?"Fixed WAT":"Auto";var t2=document.getElementById("moreThemeVal");if(t2){var cur=document.documentElement.getAttribute("data-theme")||"dark";t2.textContent=cur==="dark"?"Dark":"Light";}m.classList.toggle("open");};window.tzMore=function(){if(window.FXTZ&&FXTZ.toggle)FXTZ.toggle();};window.themeMore=function(){var b=document.getElementById("themeBtn");if(b)b.click();};
  document.body.appendChild(sheet);
  document.body.appendChild(bar);
  /* Menu sign-in link flips to Sign out once fxAuth reports a session (auth.js may load after this file, so retry briefly). */
  function fxMenuAuth(){
    var a=document.getElementById("fxMoreAuth");
    if(!a||!window.fxAuth||!fxAuth.user)return;
    if(fxAuth.user()){a.textContent="Sign out";a.setAttribute("href","#");a.onclick=function(e){e.preventDefault();fxAuth.signOut().then(function(){location.reload();});};}
  }
  (function fxMoreAuth(n){
    if(!window.fxAuth||!fxAuth.on){if(n>0)setTimeout(function(){fxMoreAuth(n-1);},600);return;}
    try{fxAuth.on(function(){fxMenuAuth();});}catch(e){}
    fxMenuAuth();
  })(20);
})();
