// Config-driven affiliate CTA. Reads /affiliate.json (edited from the admin dashboard).
// One system, four placements, chosen per slot with data-cta (legacy data-banner still works):
//   data-banner or data-cta="banner"  green bookmaker banner card
//   data-cta="top"     premium CTA directly under the Top 15 acca of the day
//   data-cta="match"   contextual CTA under a match prediction and odds
//   data-cta="slip"    prominent CTA right after a built bet slip
// Welcome-bonus wording appears ONLY if bonus_text is set in affiliate.json (verified offers).
(function(){
  var cfg=null;
  function esc(s){return String(s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
  fetch("/affiliate.json").then(function(r){return r.ok?r.json():null;}).then(function(d){
    if(!d||!d.enabled||!d.url)return;
    cfg=d;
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
        cfg=m;
      }
    }
    var st=document.createElement("style");
    st.textContent=
    ".bet-cta{margin:14px 0 4px}"
    +".betbtn{display:block;width:100%;min-height:48px;padding:13px 16px;border-radius:12px;background:linear-gradient(135deg,#F5B544,#E9A21C);color:#0B1220;font-weight:800;text-align:center;text-decoration:none;font-size:16px;line-height:1.3;box-shadow:0 4px 14px rgba(245,181,68,.35);transition:transform .12s ease,filter .12s ease;-webkit-tap-highlight-color:rgba(245,181,68,.25)}"
    +".betbtn:hover{filter:brightness(1.06)}.betbtn:active{transform:scale(.985)}"
    +".betfine{margin:7px 0 0;font-size:11px;color:#5b6b60;text-align:center}"
    +".betcard{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-radius:14px;background:linear-gradient(135deg,#0E4A34,#17694A);color:#fff;box-shadow:0 6px 18px rgba(14,74,52,.25)}"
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
    fill();setInterval(fill,1200);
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
  function fill(){
    if(!cfg)return;
    var slots=document.querySelectorAll(".bet-cta:not([data-done])");
    for(var i=0;i<slots.length;i++){
      var s=slots[i];s.setAttribute("data-done","1");
      var v=s.getAttribute("data-cta")||(s.hasAttribute("data-banner")?"banner":"");
      s.innerHTML=v==="banner"?banner():v==="top"?topCta():v==="match"?matchCta():v==="slip"?slipCta():inlineBtn();
    }
  }
})();
