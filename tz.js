/* Fixturio timezone helper: kickoff times follow the visitor's device by default,
   with a one-tap switch to West Africa Time. Choice is remembered on the device. */
(function(){
  "use strict";
  var KEY="fx:tzmode", LAGOS="Africa/Lagos", mode="auto";
  try{ var m=localStorage.getItem(KEY); if(m==="wat"||m==="auto") mode=m; }catch(e){}
  function zone(){
    if(mode==="wat") return LAGOS;
    try{ var z=Intl.DateTimeFormat().resolvedOptions().timeZone; return z||LAGOS; }catch(e){ return LAGOS; }
  }
  function suffix(){
    var z=zone(); if(z===LAGOS) return " WAT";
    try{
      var parts=new Intl.DateTimeFormat("en-GB",{timeZone:z,timeZoneName:"short"}).formatToParts(new Date());
      for(var i=0;i<parts.length;i++) if(parts[i].type==="timeZoneName"&&parts[i].value) return " "+parts[i].value;
    }catch(e){}
    return "";
  }
  window.FXTZ={
    zone:zone, suffix:suffix,
    mode:function(){return mode;},
    set:function(m){ mode=(m==="wat")?"wat":"auto"; try{localStorage.setItem(KEY,mode);}catch(e){} location.reload(); },
    toggle:function(){ FXTZ.set(mode==="auto"?"wat":"auto"); }
  };
  function inject(){
    try{
      var b=document.createElement("button");
      b.id="fxtzToggle"; b.type="button";
      function label(){
        if(mode==="auto"){
          var z=zone();
          b.textContent="Times: Auto";
          b.title="Kickoff times follow your device timezone"+(z&&z!==LAGOS?" ("+z+")":" (West Africa Time")+") . Tap to always show West Africa Time.";
        }else{
          b.textContent="Times: WAT";
          b.title="Kickoff times are fixed to West Africa Time. Tap to follow your device timezone.";
        }
      }
      label();
      b.style.cssText="padding:7px 12px;border-radius:999px;border:1px solid var(--line,#33383f);background:var(--s1,#16181d);color:var(--fg,#e8eaed);font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.35);cursor:pointer";
      var st=document.createElement("style"); st.textContent="#fxtzToggle{position:fixed;right:16px;bottom:64px;z-index:70}@media (max-width:767px){#fxtzToggle{bottom:calc(126px + env(safe-area-inset-bottom))}}"; (document.head||document.documentElement).appendChild(st);
      b.onclick=function(){ FXTZ.toggle(); };
      (document.body||document.documentElement).appendChild(b);
    }catch(e){}
  }
  if(document.readyState==="loading"){ document.addEventListener("DOMContentLoaded",inject); } else { inject(); }
})();
