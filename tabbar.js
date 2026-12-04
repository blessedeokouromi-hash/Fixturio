// Fixturio unified navigation: one bottom bar (Home, Live, Predictions,
// Community, More) + categorized More drawer on phones; one top nav row with
// a grouped More menu on desktop. Injected on every page.
(function(){
  var here=location.pathname.replace(/index\.html?$/,'').replace(/\/+$/,'')||'/';
  function isOn(href,group){if(href===here)return true;if(group)for(var i=0;i<group.length;i++)if(group[i]===here)return true;return false;}
  var PRED=['/picks.html','/global-picks.html','/today-predictions.html','/weekend-predictions.html'];
  var MAT=['/','/match.html','/team.html'];
  var MAIN=[['Matches','/',MAT],['Live','/live.html',null],['Predictions','/picks.html',PRED],['Basketball','/basketball.html',null],['Standings','/standings.html',null],['Lower Leagues','/lowerleagues.html',null],['News','/news.html',null],['Video','/video.html',null],['Community','/community.html',null]];
  var MORE=[['MY FIXTURIO',[['Saved','/saved.html'],['Profile','/profile.html'],['Global picks','/global-picks.html'],['Weekend picks','/weekend-predictions.html']]],['TOOLS',[['Builder','/builder.html'],['Bet codes','/betcode.html'],['Calculators','/tools.html'],['Odds converter','/convert.html']]],['ACCOUNT',[['Wallet','/wallet.html'],['Sign in / Account','/auth.html'],['About Fixturio','/info.html'],['Assistant','/assistant.html']]]];
  var DRAWER=[['FOOTBALL',[['Matches','/'],['Standings','/standings.html'],['Lower Leagues','/lowerleagues.html']]],['DISCOVER',[['News','/news.html'],['Video','/video.html'],['Basketball','/basketball.html']]],['MY FIXTURIO',[['Predictions','/picks.html'],['Global picks','/global-picks.html'],['Weekend picks','/weekend-predictions.html'],['Saved','/saved.html'],['Profile','/profile.html']]],['TOOLS',[['Builder','/builder.html'],['Bet codes','/betcode.html'],['Calculators','/tools.html'],['Odds converter','/convert.html']]],['ACCOUNT',[['Wallet','/wallet.html'],['Sign in / Account','/auth.html'],['About Fixturio','/info.html'],['Assistant','/assistant.html']]]];
  var style=document.createElement('style');
  style.textContent=
  '.tabbar{position:fixed;left:0;right:0;bottom:0;z-index:80;display:none;background:var(--s1,var(--fx-card,#14181F));border-top:1px solid var(--line,var(--fx-line,#232A33));padding:4px 6px calc(6px + env(safe-area-inset-bottom))}'+
  '.tbi{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:7px 2px 5px;font-size:11px;font-weight:800;color:var(--mu,var(--fx-muted,#98A2B0));text-decoration:none;border:0;appearance:none;-webkit-appearance:none;background:var(--s1,var(--fx-card,#14181F));font-family:inherit}'+
  '.tbi svg{width:22px;height:22px;display:block;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}'+
  '.tbi.on{color:var(--amb,#B7F84A)}'+
  '.fxn-top{display:none;gap:2px;align-items:center;flex-wrap:wrap;padding:6px 12px 10px;background:var(--s1,var(--fx-card,#14181F));border-bottom:1px solid var(--line,var(--fx-line,#232A33))}'+
  '.fxn-top a,.fxn-ddbtn{font-size:13px;font-weight:800;color:var(--mu,var(--fx-muted,#98A2B0));text-decoration:none;padding:7px 11px;border-radius:999px;border:0;background:transparent;font-family:inherit;line-height:1.3;cursor:pointer}'+
  '.fxn-top a:hover,.fxn-ddbtn:hover{color:var(--tx,var(--fx-text,#F2F5F7))}'+
  '.fxn-top a.on{color:var(--amb,#B7F84A);background:rgba(183,248,74,.12)}'+
  '.fxn-dd{position:relative}'+
  '.fxn-ddpanel{position:absolute;top:calc(100% + 6px);left:0;z-index:90;display:none;grid-template-columns:repeat(2,minmax(150px,1fr));gap:0 18px;background:var(--s1,var(--fx-card,#14181F));border:1px solid var(--line,var(--fx-line,#232A33));border-radius:14px;padding:12px 14px;box-shadow:0 12px 32px rgba(0,0,0,.35);min-width:360px}'+
  '.fxn-dd.open .fxn-ddpanel{display:grid}'+
  '.fxn-cat{grid-column:1/-1;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--mu,var(--fx-muted,#98A2B0));margin:8px 0 2px;font-weight:800}'+
  '.fxn-cat:first-child{margin-top:0}'+
  '.fxn-ddpanel a{display:block;padding:7px 8px;border-radius:8px;font-size:13px;font-weight:700;color:var(--tx,var(--fx-text,#F2F5F7))}'+
  '.fxn-ddpanel a:hover{background:var(--s2,var(--fx-card-2,#0E1218))}'+
  '.fxn-upd{margin-left:auto;font-size:11px;color:var(--mu,var(--fx-muted,#98A2B0))}'+
  '.fxn-sheet{position:fixed;inset:0;z-index:95;display:none}.fxn-sheet.open{display:block}'+
  '.fxn-back{position:absolute;inset:0;background:rgba(0,0,0,.5);border:0;padding:0;cursor:pointer}'+
  '.fxn-panel{position:absolute;left:0;right:0;bottom:0;background:var(--s1,var(--fx-card,#14181F));border-top:1px solid var(--line,var(--fx-line,#232A33));border-radius:18px 18px 0 0;max-height:78vh;overflow-y:auto;padding:8px 16px calc(20px + env(safe-area-inset-bottom))}'+
  '.fxn-head{display:flex;align-items:center;justify-content:space-between;padding:6px 0 10px}.fxn-head b{font-size:16px;color:var(--tx,var(--fx-text,#F2F5F7))}'+
  '.fxn-x{border:0;background:var(--s2,var(--fx-card-2,#0E1218));color:var(--tx,var(--fx-text,#F2F5F7));width:34px;height:34px;border-radius:50%;font-size:15px;font-weight:800;cursor:pointer}'+
  '.fxn-cat2{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--mu,var(--fx-muted,#98A2B0));font-weight:800;margin:12px 0 5px}'+
  '.fxn-ls{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}'+
  '.fxn-ls a,.fxn-ls .fxn-lbtn{display:block;padding:10px 6px;border:1px solid var(--line,var(--fx-line,#232A33));border-radius:10px;font-size:13px;font-weight:700;color:var(--tx,var(--fx-text,#F2F5F7));text-decoration:none;text-align:center;font-family:inherit;background:transparent;cursor:pointer}'+
  '@media(min-width:768px){.fxn-top{display:flex}nav.tabs,nav.tabsx{display:none!important}.fxn-sheet{display:none!important}.tabbar{display:none!important}}'+
  '@media(max-width:767px){.tabbar{display:flex}nav.tabs,nav.tabsx{display:none}body{padding-bottom:92px}#themeBtn{display:none!important}}';
  document.head.appendChild(style);

  // Mobile bottom bar
  var IC={
    home:'<path d="M4 11l8-7 8 7"/><path d="M6 10v9h12v-9"/>',
    live:'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>',
    pred:'<path d="M7 4h10v4.6a5 5 0 0 1-10 0z"/><path d="M7 5H4.4a2.9 2.9 0 0 0 3 3.8M17 5h2.6a2.9 2.9 0 0 1-3 3.8"/><path d="M12 13.6V18M9.5 20.5h5"/>',
    com:'<path d="M4 6h16v10H9l-5 4z"/>',
    more:'<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>'
  };
  var bar=document.createElement('nav');bar.className='tabbar';bar.setAttribute('aria-label','Main');
  var TABS=[['Home','/',IC.home,MAT],['Live','/live.html',IC.live,null],['Predictions','/picks.html',IC.pred,PRED],['Community','/community.html',IC.com,null]];
  bar.innerHTML=TABS.map(function(t){var o=isOn(t[1],t[3])?' on':'';return '<a class="tbi'+o+'" href="'+t[1]+'"><svg viewBox="0 0 24 24" aria-hidden="true">'+t[2]+'</svg>'+t[0]+'</a>';}).join('')+
    '<button class="tbi" type="button" id="fxnMoreBtn"><svg viewBox="0 0 24 24" aria-hidden="true">'+IC.more+'</svg>More</button>';
  document.body.appendChild(bar);
  // Remove any legacy duplicate bottom bars (old homepage bar, old nav rows)
  try{
    document.querySelectorAll('.tabbar').forEach(function(b){if(b!==bar){b.style.display='none';}});
    document.querySelectorAll('nav.tabs,nav.tabsx,.morelist').forEach(function(n){n.style.display='none';});
  }catch(e){}

  // Mobile drawer
  var sheet=document.createElement('div');sheet.className='fxn-sheet';sheet.id='fxnSheet';
  sheet.innerHTML='<button class="fxn-back" type="button" aria-label="Close menu"></button><div class="fxn-panel"><div class="fxn-head"><b>Fixturio</b><button class="fxn-x" type="button" aria-label="Close">&#10005;</button></div>'+
    DRAWER.map(function(g){return '<div class="fxn-cat2">'+g[0]+'</div><div class="fxn-ls">'+g[1].map(function(l){return '<a href="'+l[1]+'">'+l[0]+'</a>';}).join('')+'</div>';}).join('')+'<div class="fxn-cat2">DISPLAY</div><div class="fxn-ls"><button class="fxn-lbtn" type="button" id="fxnTheme"><span id="fxnThemeLab">Dark mode</span></button></div></div>';
  document.body.appendChild(sheet);
  window.fxnTheme=function(){var r=document.documentElement;var cur=r.getAttribute('data-theme')||(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');var nx=cur==='dark'?'light':'dark';r.setAttribute('data-theme',nx);try{localStorage.setItem('fx-theme',nx);}catch(e){}var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',nx==='dark'?'#0C1626':'#F2F5FA');var l=document.getElementById('fxnThemeLab');if(l)l.textContent=nx==='dark'?'Light mode':'Dark mode';var tb=document.getElementById('themeBtn');if(tb&&tb.onclick)tb.onclick();};
window.fxnMore=function(open){var s=document.getElementById('fxnSheet');if(!s)return;var willOpen=(open===undefined)?!s.classList.contains('open'):!!open;if(willOpen){var cur=document.documentElement.getAttribute('data-theme')||(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');var l=document.getElementById('fxnThemeLab');if(l)l.textContent=cur==='dark'?'Light mode':'Dark mode';}s.classList.toggle('open',willOpen);document.body.style.overflow=willOpen?'hidden':'';};
  document.getElementById('fxnMoreBtn').addEventListener('click',function(){window.fxnMore();});
  sheet.querySelector('.fxn-back').addEventListener('click',function(){window.fxnMore(false);});
  sheet.querySelector('.fxn-x').addEventListener('click',function(){window.fxnMore(false);});

  // Sign-in / account pill in the page header (shared, self-styled)
  var hd=document.querySelector('header');
  if(hd&&!hd.querySelector('.authlnk')){
    var pill=document.createElement('a');
    pill.className='fxn-auth';pill.href='/auth.html';pill.textContent='Sign in';
    pill.setAttribute('style','flex:none;margin-left:auto;background:#FFD54A;color:#3A2A00;font-weight:800;font-size:13px;padding:7px 14px;border-radius:999px;text-decoration:none;line-height:1.3;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.15)');
    hd.style.display='flex';hd.style.alignItems='center';hd.style.flexWrap='nowrap';hd.style.gap='12px';hd.appendChild(pill);
  }

// Desktop top nav row
  if(window.matchMedia('(min-width:768px)').matches){
    var top=document.createElement('nav');top.className='fxn-top';top.setAttribute('aria-label','Main');
    top.innerHTML=MAIN.map(function(m){return '<a href="'+m[1]+'" class="'+(isOn(m[1],m[2])?'on':'')+'">'+m[0]+'</a>';}).join('')+
      '<span class="fxn-dd"><button class="fxn-ddbtn" type="button">More &#9662;</button><span class="fxn-ddpanel">'+MORE.map(function(g){return '<span class="fxn-cat">'+g[0]+'</span>'+g[1].map(function(l){return '<a href="'+l[1]+'">'+l[0]+'</a>';}).join('');}).join('')+'</span></span>';
    var h=document.querySelector('header');
    var upd=document.getElementById('upd');
    if(upd){var u=document.createElement('span');u.className='fxn-upd';while(upd.firstChild)u.appendChild(upd.firstChild);upd.parentNode.removeChild(upd);top.appendChild(u);}
    if(h&&h.parentNode)h.parentNode.insertBefore(top,h.nextSibling);else document.body.insertBefore(top,document.body.firstChild);
    var dd=top.querySelector('.fxn-dd');
    dd.querySelector('.fxn-ddbtn').addEventListener('click',function(e){e.stopPropagation();dd.classList.toggle('open');});
    document.addEventListener('click',function(e){if(!dd.contains(e.target))dd.classList.remove('open');});
  }
})();
