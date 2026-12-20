// Config-driven affiliate CTA. Reads /affiliate.json (edited from the admin dashboard).
// One system, four placements, chosen per slot with data-cta (legacy data-banner still works):
//   data-banner or data-cta="banner"  green bookmaker banner card
//   data-cta="top"     premium CTA directly under the Top 15 acca of the day
//   data-cta="match"   contextual CTA under a match prediction and odds
//   data-cta="slip"    prominent CTA right after a built bet slip
// Welcome-bonus wording appears ONLY if bonus_text is set in affiliate.json (verified offers).
(function(){
  var cfg=null,ALL=null;
  var BR=["cta_top","cta_match","cta_slip","cta_banner","cta_inline",
    "top_title","top_text","match_title","match_text",
    "banner_title","banner_text","slip_text","bonus_text"];
  function mrg(pp){
    var m={};for(var k in ALL)m[k]=ALL[k];
    for(var k2 in pp)m[k2]=pp[k2];
    for(var i3=0;i3<BR.length;i3++){if(pp[BR[i3]]===undefined)delete m[BR[i3]];}
    return m;
  }
  function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
  fetch("/affiliate.json").then(function(r){return r.ok?r.json():null;}).then(function(d){
    if(!d||!d.enabled||!d.url)return;
    cfg=d;ALL=d;
    /* Multi-partner support: pick ONE partner per visitor and overlay its fields. */
    if(d.partners&&d.partners.length){
      var pi=-1;
      try{pi=parseInt(localStorage.getItem("fx_aff_pick"),10);}catch(e){}
      if(isNaN(pi)||pi<0||pi>=d.partners.length){
        pi=Math.floor(Math.random()*d.partners.length);
        try{localStorage.setItem("fx_aff_pick",String(pi));}catch(e2){}
      }
      var pp=d.partners[pi];
      if(pp&&pp.url){
        var m={};for(var k in d)m[k]=d[k];
        for(var k2 in pp)m[k2]=pp[k2];
        
        for(var i3=0;i3<BR.length;i3++){if(pp[BR[i3]]===undefined)delete m[BR[i3]];}
        cfg=m;
      }
    }
    var st=document.createElement("style");
    st.textContent=
    ".bet-cta{margin:14px 0 4px}"
    +".betbtn{display:block;width:100%;min-height:48px;padding:13px 16px;border-radius:12px;background:linear-gradient(135deg,#F5B544,#E9A21C);color:#0B1220;font-weight:800;text-align:center;text-decoration:none;font-size:16px;line-height:1.3;box-shadow:0 4px 14px rgba(245,181,68,.35);transition:transform .12s ease,filter .12s ease;-webkit-tap-highlight-color:rgba(245,181,68,.25)}"
    +".betbtn:hover{filter:brightness(1.06)}.betbtn:active{transform:scale(.985)}"
    +".betfine{margin:7px 0 0;font-size:11px;color:#5b6b60;text-align:center}"
    +".fxad{width:100%;max-width:728px;margin:4px 0 10px;padding:14px 16px;border-radius:16px;background:linear-gradient(160deg,var(--c1,#141B29),var(--c0,#0B1220));border:1px solid rgba(180,255,57,.22);box-shadow:0 6px 18px rgba(0,0,0,.35);box-sizing:border-box;text-align:left}.fxad-tag{display:inline-block;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--mu,#8fa0b8);border:1px solid rgba(143,160,184,.3);border-radius:999px;padding:2px 8px;margin:0 0 8px}.fxad-brand{display:block;font-size:21px;font-weight:800;color:var(--lime,#B4FF39)}.fxad-line{display:block;font-size:13px;color:var(--tx2,#AEBFDD);margin:4px 0 0;line-height:1.45}.fxad-bonus{display:block;font-size:13px;font-weight:700;font-style:normal;color:var(--lime,#B4FF39);margin:4px 0 0}.fxad-btn{display:inline-block;min-height:46px;line-height:46px;padding:0 20px;border-radius:12px;background:linear-gradient(135deg,#B4FF39,#8FE01F);color:#0B1220;font-weight:800;font-size:15px;text-decoration:none;margin-top:12px;box-shadow:0 4px 14px rgba(180,255,57,.25);transition:filter .12s ease}.fxad-btn:active{transform:scale(.985)}.fxad-btn:hover{filter:brightness(1.05)}.fxad-fine{margin:8px 0 0;font-size:10.5px;color:var(--mu,#5f6f86)}.fxad-c{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;padding:10px 12px;border-radius:12px;max-width:none}.fxad-c .fxad-tag{margin:0}.fxad-c .fxad-brand{font-size:15px}.fxad-c .fxad-line{flex:1 1 150px;margin:0;font-size:12px}.fxad-btn-s{min-height:38px;line-height:38px;padding:0 14px;font-size:13px;margin-top:0}.betcard{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-radius:14px;background:linear-gradient(135deg,#0E4A34,#17694A);color:#fff;box-shadow:0 6px 18px rgba(14,74,52,.25)}.fxad-btn{white-space:nowrap}@media(max-width:760px){.fxad{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:2px 0 8px;padding:8px 12px;border-radius:12px;box-shadow:none}.fxad-tag{margin:0;padding:1px 7px;font-size:8.5px}.fxad .fxad-brand{font-size:15px}.fxad-line{flex:1 1 130px;font-size:12px;margin:0;line-height:1.3}.fxad-bonus{font-size:11.5px;margin:0}.fxad-btn{min-height:34px;line-height:34px;padding:0 14px;font-size:12.5px;margin-top:0;box-shadow:none}.fxad-fine{flex-basis:100%;margin:0;font-size:9px}.fxad:not(.fxad-c) .fxad-line,.fxad:not(.fxad-c) .fxad-bonus{flex-basis:100%}}"
    +".betcard div{min-width:0}.betcard b{display:block;font-size:15px}.betcard small{display:block;font-size:12px;color:#cfe3d8;margin-top:2px}"
    +".betbtn-s{width:auto;min-height:44px;padding:11px 16px;font-size:14px;white-space:nowrap}"
    +".bettop{margin-top:2px;padding:16px;border-radius:16px;background:linear-gradient(160deg,#101d30,#0E3529);border:1px solid rgba(233,190,90,.35)}"
    +".bettop b{display:block;font-size:15px;color:#f5b544}"
    +".bettop small{display:block;font-size:12.5px;color:#AEBFDD;margin:3px 0 12px}"
    +".betrow{display:flex;align-items:center;gap:12px;padding:13px 14px;border-radius:12px;background:var(--s1,#f3f5f7);border-left:3px solid #17694A}"
    +".betrow>div{min-width:0;flex:1}.betrow b{display:block;font-size:14px}.betrow small{display:block;font-size:11.5px;color:var(--mu,#6b7683);margin-top:2px}"
    +".betrow .betbtn{width:auto;min-height:44px;padding:10px 16px;font-size:14px;white-space:nowrap;flex-shrink:0}"
    +".betslip{margin:14px 0 0;padding:14px;border-radius:14px;background:linear-gradient(135deg,#0E4A34,#17694A);text-align:center}"
    +".betslip b{display:block;font-size:14px;color:#cfe3d8;margin-bottom:10px}"
    +".betslip .betfine{color:rgba(255,255,255,.78)}"
    +"@media(max-width:640px){.betrow{flex-direction:column;align-items:stretch}.betrow .betbtn{width:100%}}";
    document.head.appendChild(st);
    fill();setInterval(fill,1200);lockHeight();
    var rzT=null;window.addEventListener("resize",function(){clearTimeout(rzT);rzT=setTimeout(lockHeight,200);});
  }).catch(function(){});
  function brand(){return esc(cfg.brand||"1xBet");}
  function link(text,aria){
    return '<a class="betbtn" href="'+esc(cfg.url)+'" target="_blank" rel="nofollow sponsored noopener" aria-label="'+esc(aria||text)+'">'+esc(text)+'</a>';
  }
  function fine(){
    return '<p class="betfine">18+. Opens the bookmaker in a new tab. Please gamble responsibly.</p>';
  }
  function topCta(){
    var b=brand();
    return '<div class="bettop"><b>'+esc(cfg.top_title||"Like these picks?")+'</b><small>'
      +esc(cfg.top_text||("Our safest legs, gathered in one slip. Take them straight to "+b+"."))+'</small>'
      +link(cfg.cta_top||"Back Your Picks")+fine()+'</div>';
  }
  function matchCta(){
    var b=brand();
    return '<div class="betrow"><div><b>'+esc(cfg.match_title||"Back this call")+'</b><small>'
      +esc(cfg.match_text||("Like our read on this match? "+b+" has live prices on every market."))+'</small></div>'
      +link(cfg.cta_match||("Place Your Bet on "+b),"Place your bet on "+b)+fine()+'</div>';
  }
  function slipCta(){
    var b=brand();
    return '<div class="betslip"><b>'+esc(cfg.slip_text||"Slip ready. Stake it where the odds are live.")+'</b>'
      +link(cfg.cta_slip||("Take This Slip to "+b))+fine()+'</div>';
  }
  function banner(){
    var b=brand();
    var bonus=cfg.bonus_text?(" "+esc(cfg.bonus_text)+" 18+, T&amp;Cs apply."):"";
    return '<section class="betcard"><div><b>'+esc(cfg.banner_title||"Think you can call today's games?")+'</b><small>'
      +esc(cfg.banner_text||("Back your picks on "+b+"."))+bonus+'</small></div>'
      +'<a class="betbtn betbtn-s" href="'+esc(cfg.url)+'" target="_blank" rel="nofollow sponsored noopener" aria-label="Place your bet on '+b+'">'
      +esc(cfg.cta_banner||("Place Your Bet on "+b))+'</a></section>';
  }
  function inlineBtn(){
    var b=brand();
    return link(cfg.cta_inline||("Back these picks on "+b))+fine();
  }
  function houseAd(c,pc){
    pc=pc||cfg;
    var b=esc(pc.brand||cfg.brand||"1xBet");
    var bonus=pc.bonus_text?'<em class="fxad-bonus">'+esc(pc.bonus_text)+'</em>':(pc.ad_sub?'<small class="fxad-line">'+esc(pc.ad_sub)+'</small>':'');
    if(c){
      return '<section class="fxad fxad-c" aria-label="Sponsored offer">'
        +'<span class="fxad-tag">Sponsored</span>'
        +'<b class="fxad-brand">'+b+'</b>'
        +'<small class="fxad-line">'+esc(pc.ad_text||("Back your picks on "+b+"."))+'</small>'
        +'<a class="fxad-btn fxad-btn-s" href="'+esc(pc.url||cfg.url)+'" target="_blank" rel="nofollow sponsored noopener" aria-label="Place your bet on '+b+'">'
        +esc(pc.cta_banner||("Place Your Bet on "+b))+'</a></section>';
    }
    return '<section class="fxad" aria-label="Sponsored offer">'
      +'<span class="fxad-tag">Sponsored</span>'
      +'<b class="fxad-brand">'+b+'</b>'
      +'<small class="fxad-line">'+esc(pc.ad_text||("Back your picks on "+b+". Odds on every match we cover."))+'</small>'
      +bonus
      +'<a class="fxad-btn" href="'+esc(pc.url||cfg.url)+'" target="_blank" rel="nofollow sponsored noopener" aria-label="Place your bet on '+b+'">'
      +esc(pc.cta_banner||("Place Your Bet on "+b))+'</a>'
      +'<p class="fxad-fine">18+. T&amp;Cs apply. Opens the bookmaker in a new tab. Please gamble responsibly.</p>'
      +'</section>';
  }
  /* The partner cards wrap their copy differently, so the slot's height
     changed on every 6s rotation and the whole page below it jumped.
     Measure every partner once at the slot's real width and pin the slot
     to the tallest card, so rotation swaps content in place. */
  function lockHeight(){
    var parts=(ALL&&ALL.partners&&ALL.partners.length)?ALL.partners:null;
    if(!parts||parts.length<2)return;
    var live=document.querySelector("#ad-banner .fxad,#ad-native .fxad");
    var w=live?live.getBoundingClientRect().width:0;
    if(!w)return;
    var probe=document.createElement("div");
    probe.style.cssText="position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none";
    probe.style.width=w+"px";
    document.body.appendChild(probe);
    var max=0;
    for(var i=0;i<parts.length;i++){
      probe.innerHTML=houseAd(false,mrg(parts[i]));
      var h=probe.firstElementChild?probe.firstElementChild.getBoundingClientRect().height:0;
      if(h>max)max=h;
    }
    probe.parentNode.removeChild(probe);
    if(max>0){
      var old=document.getElementById("fxad-lock");if(old)old.parentNode.removeChild(old);
      var st2=document.createElement("style");st2.id="fxad-lock";
      st2.textContent=".fxad:not(.fxad-c){min-height:"+Math.ceil(max+1)+"px}";
      document.head.appendChild(st2);
    }
  }
  /* The empty third-party ad slots (#ad-banner, #ad-native) now carry our own
     affiliate advert for the visitor's picked partner. If an ad network zone is
     ever restored into a slot, ours steps aside. */
  var ROTI=0,TICK=0;
  function curPc(){
    var parts=(ALL&&ALL.partners&&ALL.partners.length)?ALL.partners:null;
    return parts?mrg(parts[ROTI%parts.length]):cfg;
  }
  /* Auto-rotate the top slot's brand every ~6s, like a real ad network slot. */
  function rotate(){
    var parts=(ALL&&ALL.partners&&ALL.partners.length)?ALL.partners:null;
    if(!parts)return;
    ROTI=(ROTI+1)%parts.length;
    var ad=document.querySelectorAll("#ad-banner,#ad-native");
    for(var j=0;j<ad.length;j++){
      var kids=ad[j].children,mine=0,foreign=false;
      for(var q=0;q<kids.length;q++){
        if(kids[q].classList&&kids[q].classList.contains("fxad"))mine++;else foreign=true;
      }
      if(mine===1&&!foreign){var comp2=ad[j].classList.contains("fxl-slot");ad[j].innerHTML=houseAd(comp2,curPc());}
    }
  }
  /* Football page: compact Sponsored card under the league groups, like the
     homepage. One per 8 league sections, capped at 6. */
  function syncLive(){
    if(!/live\.html$/.test(location.pathname))return;
    var app=document.getElementById("app");
    if(!app)return;
    var oldm=app.querySelectorAll(".fxl");
    for(var r=0;r<oldm.length;r++){
      var pv=oldm[r].previousElementSibling;
      if(!pv||!pv.classList||!pv.classList.contains("lsec"))oldm[r].remove();
    }
    var secs=app.querySelectorAll(".lsec");
    if(secs.length<6)return;
    var cap=6,made=0;
    var parts=(ALL&&ALL.partners&&ALL.partners.length)?ALL.partners:null;
    for(var i=7;i<secs.length&&made<cap;i+=8){
      var nx=secs[i].nextElementSibling;
      if(nx&&nx.classList&&nx.classList.contains("fxl")){made++;continue;}
      var d=document.createElement("div");d.className="adslot fxl";
      d.innerHTML=houseAd(true,parts?mrg(parts[made%parts.length]):null);
      secs[i].parentNode.insertBefore(d,secs[i].nextSibling);
      made++;
    }
  }
  function adSlots(){
    if(!cfg)return;
    /* Pages that re-render their <main> (news, saved) wipe the native slot:
       recreate it at the top of main when it disappears. */
    if(!document.getElementById("ad-native")){
      var ap=document.querySelector("main#app")||document.querySelector("main");
      if(ap){var d0=document.createElement("div");d0.className="adslot";d0.id="ad-native";ap.insertBefore(d0,ap.firstChild);}
    }
    var ad=document.querySelectorAll("#ad-banner,#ad-native");
    var lastTop=null;
    for(var j=0;j<ad.length;j++){
      var s2=ad[j],kids=s2.children,mine=false,foreign=false;
      for(var q=0;q<kids.length;q++){
        if(kids[q].classList&&kids[q].classList.contains("fxad"))mine=true;else foreign=true;
      }
      if(mine&&foreign){var mm=s2.querySelectorAll(".fxad");for(var w=0;w<mm.length;w++)mm[w].remove();}
      else{
        var comp=s2.classList.contains("fxl-slot");
        /* One sponsored card per screenful: when a slot sits under 700px below
           the card already shown, leave it empty rather than stacking two
           identical adverts back to back on short pages (community, wallet,
           builder, the match-not-found page). Re-evaluated each cycle, so a
           slot that later moves down the page fills normally. */
        var top=s2.getBoundingClientRect().top+window.pageYOffset;
        if(lastTop!==null&&Math.abs(top-lastTop)<700){
          if(s2.firstElementChild)s2.innerHTML="";
          continue;
        }
        lastTop=top;
        if(!mine||mine>1)s2.innerHTML=houseAd(comp,curPc());
      }
    }
    /* Under-league slots (one per 3 league groups on the homepage), capped like
       the old network fill was. Document order keeps the top ones first. */
    var cap=12,made=0;
    var inf=document.querySelectorAll(".ad-infeed");
    for(var f=0;f<inf.length&&made<cap;f++){
      var s3=inf[f],k3=s3.children,mine3=false,for3=false;
      for(var q2=0;q2<k3.length;q2++){
        if(k3[q2].classList&&k3[q2].classList.contains("fxad"))mine3=true;else for3=true;
      }
      if(mine3)made++;
      else if(!mine3&&!for3){
        var parts2=(ALL&&ALL.partners&&ALL.partners.length)?ALL.partners:null;
        s3.innerHTML=houseAd(true,parts2?mrg(parts2[made%parts2.length]):null);
        made++;
      }
    }    syncLive();
  }
  function fill(){
    if(!cfg)return;
    TICK++;
    if(TICK%5===0)rotate();
    adSlots();
    var slots=document.querySelectorAll(".bet-cta:not([data-done])");
    for(var i=0;i<slots.length;i++){
      var s=slots[i];s.setAttribute("data-done","1");
      var v=s.getAttribute("data-cta")||(s.hasAttribute("data-banner")?"banner":"");
      s.innerHTML=v==="banner"?banner():v==="top"?topCta():v==="match"?matchCta():v==="slip"?slipCta():inlineBtn();
    }
  }
})();
