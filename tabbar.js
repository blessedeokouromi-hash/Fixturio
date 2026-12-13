// Shared bottom tab bar: the homepage's phone menu, injected on every other
// page. The CSS hides it on desktop, so wide screens keep the top pills.
(function(){
  var items=[["/standings.html","Standings"],["/news.html","News"],["/video.html","Video"],["/tools.html","Tools"],["/community.html","Community"],["/profile.html","Profile"],["/builder.html","Builder"],["/betcode.html","Codes"],["/wallet.html","Wallet"],["/info.html","About"],["/auth.html","Sign in"]];
  var home=(location.pathname.replace(/index\.html$/,"").replace(/\/+$/,"")||"/")==="/";
  /* On the homepage Video and Codes already sit in the quick-links row (and Codes in the tab bar), so the menu skips them there. */
  var more='<a href="/corner-ai.html" data-ckai style="display:none">Corner Kick AI</a>'+items.filter(function(it){return !(home&&(it[0]==="/video.html"||it[0]==="/betcode.html"));}).map(function(it){return '<a href="'+it[0]+'">'+it[1]+"</a>";}).join("").replace('<a href="/auth.html">Sign in</a>','<a id="fxMoreAuth" href="/auth.html">Sign in</a>')+'';
  var tabs = [
    {href:"/", label:"Home", icon:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6l4.2 3-1.6 4.9H9.4l-1.6-4.9z"/>'},
    {href:"/live.html", label:"Football", icon:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/><path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4"/>'},
    {href:"/picks.html", label:"Top 10", icon:'<path d="M7 4h10v4.6a5 5 0 0 1-10 0z"/><path d="M7 5H4.4a2.9 2.9 0 0 0 3 3.8M17 5h2.6a2.9 2.9 0 0 1-3 3.8"/><path d="M12 13.6V18M9.5 20.5h5"/>'},
    {href:"/basketball.html", label:"Basketball", icon:'<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3.4 2.4 3.4 14.6 0 17M12 3.5c-3.4 2.4-3.4 14.6 0 17"/>'},
    {href:"/betcode.html", label:"Codes", icon:'<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>'}
  ];
  var here = location.pathname.replace(/index\.html$/,"").replace(/\/+$/,"") || "/";
  var style = document.createElement("style");
  style.textContent = ".tabbar{position:fixed;left:0;right:0;bottom:0;z-index:80;display:none;background:var(--s1);border-top:1px solid var(--line);padding:4px 6px calc(6px + env(safe-area-inset-bottom))}\n.tbi{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:7px 2px 5px;font-size:11px;font-weight:800;color:var(--mu);text-decoration:none;border:0;appearance:none;-webkit-appearance:none;background:var(--s1);font-family:inherit}\n.tbi svg{width:22px;height:22px;display:block;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n.tbi.on{color:var(--amb)}\n.morelist{position:fixed;left:0;right:0;bottom:58px;z-index:79;display:none;background:var(--s1);border-top:1px solid var(--line);padding:10px 14px;grid-template-columns:repeat(3,1fr);gap:8px}\n.morelist.open{display:grid}\n.morelist a{padding:10px;border:1px solid var(--line);border-radius:10px;font-weight:700;font-size:13px;color:var(--tx);text-decoration:none;text-align:center}\n@media (max-width:767px){nav.tabs,nav.tabsx{display:none}.tabbar{display:flex}body{padding-bottom:72px}}";
  document.head.appendChild(style);
  var sheet = document.createElement("div");
  sheet.className = "morelist"; sheet.id = "morelist"; sheet.innerHTML = more;
  var bar = document.createElement("nav");
  bar.className = "tabbar"; bar.setAttribute("aria-label","Main");
  var hit = false;
  window.fxBack = function(){var same=false;try{same=!!document.referrer&&(new URL(document.referrer).hostname===location.hostname);}catch(e){}if(same&&history.length>1){history.back();}else{location.href="/";}};
  var backBtn = home ? "" : '<button class="tbi" type="button" onclick="fxBack()" aria-label="Go back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.5L8.5 12l6.5 6.5"/></svg>Back</button>';
  bar.innerHTML = backBtn + tabs.map(function(t){
    var on = t.href === here ? " on" : ""; if(on) hit = true;
    return '<a class="tbi'+on+'" href="'+t.href+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+t.icon+'</svg>'+t.label+'</a>';
  }).join("") + '<button class="tbi'+(hit?"":" on")+'" type="button" onclick="moreTgl()"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/></svg>More</button>';
  window.moreTgl = function(){var m=document.getElementById("morelist");if(!m)return;m.classList.toggle("open");};
  document.body.appendChild(sheet);
  document.body.appendChild(bar);
  /* Corner Kick AI nav links stay hidden until its feature flag (data/corner_model_performance.json -> flag.public) says the feature is public; a failed fetch keeps them hidden. */
  try{fetch("/data/corner_model_performance.json").then(function(r){return r.ok?r.json():null;}).then(function(f){if(f&&f.flag&&f.flag.public===true){var n=document.querySelectorAll("[data-ckai]");for(var i=0;i<n.length;i++)n[i].style.display="";}}).catch(function(){});}catch(e){}
  /* Menu sign-in link flips to Sign out once fxAuth reports a session (auth.js may load after this file, so retry briefly). */
  function fxMenuAuth(){
    var a=document.getElementById("fxMoreAuth");
    if(!a||!window.fxAuth||!fxAuth.user)return;
    if(fxAuth.user()){a.textContent="Sign out";a.setAttribute("href","#");a.onclick=function(e){e.preventDefault();fxAuth.signOut().then(function(){location.reload();});};}
  }
  /* Scroll memory: going Back lands you where you were. The page does reload
     fresh (its lists come from live data), so the scroll spot is saved as you
     read and restored once the content has rendered. */
  (function(){
    var key="fx_scroll:"+location.pathname+location.search;
    var nav=null;try{nav=performance.getEntriesByType("navigation")[0];}catch(e){}
    var isBack=nav?nav.type==="back_forward":(performance.navigation&&performance.navigation.type===2);
    try{history.scrollRestoration="manual";}catch(e){}
    var saved=0;try{saved=parseInt(sessionStorage.getItem(key)||"0",10)||0;}catch(e){}
    var t=0,restoring=false;
    if(isBack&&saved>0){
      restoring=true;var tries=0;
      (function rs(){
        tries++;
        if((document.documentElement.scrollHeight||0)>saved+60||tries>45){window.scrollTo(0,saved);restoring=false;}
        else{setTimeout(rs,110);}
      })();
    }else if(!isBack){try{sessionStorage.removeItem(key);}catch(e){}}
    window.addEventListener("scroll",function(){
      if(restoring||t)return;t=setTimeout(function(){t=0;try{sessionStorage.setItem(key,String(Math.max(0,window.scrollY||0)));}catch(e){}},250);
    },{passive:true});
  })();
  (function fxMoreAuth(n){
    if(!window.fxAuth||!fxAuth.on){if(n>0)setTimeout(function(){fxMoreAuth(n-1);},600);return;}
    try{fxAuth.on(function(){fxMenuAuth();});}catch(e){}
    fxMenuAuth();
  })(20);
})();

/* ---------- YouTube embed guard: when a rights holder blocks embedding, swap the
   broken player for a clean "Watch on YouTube" card instead of YouTube's raw error ---------- */
(function(){
  function ready(cb){
    if(window.YT&&window.YT.Player){cb();return;}
    var prev=window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady=function(){if(prev)try{prev();}catch(e){}cb();};
    if(!document.getElementById("fx-yt-api")){
      var s=document.createElement("script");s.id="fx-yt-api";s.src="https://www.youtube.com/iframe_api";s.async=true;
      document.head.appendChild(s);
    }
  }
  function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
  function card(host,watchUrl){
    var wrap=document.createElement("div");
    wrap.style.cssText="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:18px;gap:9px;background:#0c1118";
    wrap.innerHTML=
      '<div style="font-size:26px;line-height:1" aria-hidden="true">📺</div>'+
      '<b style="color:#e8eef4;font-size:15px">This clip can\u2019t play here</b>'+
      '<small style="color:#93a4b5;font-size:12.5px;max-width:420px;line-height:1.45">The rights holder restricts this video from playing outside YouTube. Watch it there instead.</small>'+
      '<a href="'+esc(watchUrl)+'" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:8px;background:#fff;color:#0f1720;font-weight:700;font-size:13.5px;padding:10px 18px;border-radius:999px;text-decoration:none;margin-top:4px">▶ Watch on YouTube</a>';
    host.appendChild(wrap);
  }
  window.fxYTGuard=function(iframe,watchUrl){
    try{
      if(!iframe||!iframe.parentElement)return;
      var src=iframe.getAttribute("src")||"";
      var m=src.match(/embed\/([A-Za-z0-9_-]{6,})/);
      if(!m)return;
      var vid=m[1],host=iframe.parentElement,id=iframe.id;
      var params={};
      try{
        var q=src.split("?")[1]||"";
        q.split("&").forEach(function(kv){var p=kv.split("=");if(p[0]&&p[0]!=="v")params[p[0]]=decodeURIComponent((p[1]||"").replace(/\+/g," "));});
      }catch(e){}
      var done=false;
      function fail(){
        if(done)return;done=true;
        var f=document.getElementById(id);if(f&&f.parentNode)f.parentNode.removeChild(f);
        var sp=host.querySelector(".spin,.vspin");if(sp&&sp.parentNode)sp.parentNode.removeChild(sp);
        card(host,watchUrl||("https://www.youtube.com/watch?v="+vid));
      }
      ready(function(){
        if(done)return;
        try{new window.YT.Player(id,{videoId:vid,playerVars:params,events:{onError:function(){fail();}}});}
        catch(e){/* API unavailable: the plain iframe stays */}
      });
    }catch(e){}
  };
})();
