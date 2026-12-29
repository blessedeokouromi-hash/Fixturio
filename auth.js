(function(){
  var sb=null,user=null,enabled=false,readyProm=null,subs=[];
  var wbalDone=null;
  // Header wallet pill: like bookmaker apps, the signed-in balance stays
  // visible on every page, one cheap call to our own wallet API per page.
  function paintWallet(){
    try{
      var top=document.querySelector('.top')||document.querySelector('.fx-topbar');
      if(!top||/wallet\.html$/.test(location.pathname))return;
      if(!user){var old=document.getElementById('wbal');if(old)old.remove();wbalDone=null;return;}
      if(wbalDone)return;
      wbalDone=fxAuth_token().then(function(tok){
        if(!tok)return;
        return fetch('/api/wallet?token='+encodeURIComponent(tok)).then(function(r){return r.json();}).then(function(d){
          if(!d||typeof d.balance!=='number')return;
          var p=document.getElementById('wbal');
          if(!p){
            p=document.createElement('a');p.id='wbal';p.className='wbpill';p.href='/wallet.html';p.title='Wallet balance';
            var lnk=top.querySelector('a.authlnk')||top.querySelector('.fx-authpill');
            if(lnk)top.insertBefore(p,lnk);else top.appendChild(p);
          }
          p.textContent='\u20a6'+((d.balance||0)/100).toLocaleString('en-NG');
        });
      }).catch(function(){wbalDone=null;});
    }catch(e){}
  }
  function fxAuth_token(){return sb?sb.auth.getSession().then(function(g){return g&&g.data&&g.data.session?g.data.session.access_token:null;}):Promise.resolve(null);}
  // Signed-in state must be visible on every page, not just the home page:
  // flip the header pill from "Sign in" to "Account" wherever it appears.
  function paintHeader(u){
    if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',function(){try{paintHeader(u);}catch(e){}});return;}
    try{
      var a=document.getElementById('authlnk')||document.querySelector('a.authlnk')||document.querySelector('.fx-authpill');
      if(!a)return;
      if(u){a.textContent='Account';a.href='/profile.html';}
      else{a.textContent='Sign in';a.href='/auth.html';}
    }catch(e){}
  }
  function emit(u){user=u;subs.forEach(function(f){try{f(u)}catch(e){}});try{paintHeader(u);}catch(e){}try{paintWallet();}catch(e){}}
  function ready(){
    if(!readyProm){
      readyProm=fetch('/auth-config.json').then(function(r){return r.json();}).then(function(c){
        if(!c||!c.url||!c.key)return Promise.resolve(null);
        return new Promise(function(res){
          var s=document.createElement('script');
          s.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
          s.onload=function(){
            try{sb=window.supabase.createClient(c.url,c.key);}catch(e){res(null);return;}
            enabled=true;
            sb.auth.getSession().then(function(g){emit(g&&g.data&&g.data.session?g.data.session.user:null);});
            try{sb.auth.onAuthStateChange(function(ev,sess){emit(sess&&sess.user?sess.user:(ev==="SIGNED_OUT"?null:user));});}catch(e){}
            setTimeout(function(){sessUser().then(function(u){emit(u);});},1500);
            res(sb);
          };
          s.onerror=function(){res(null);};
          document.head.appendChild(s);
        });
      }).catch(function(){return null;});
    }
    return readyProm;
  }
  function sessUser(){return sb?sb.auth.getSession().then(function(g){return g&&g.data&&g.data.session?g.data.session.user:null;}).catch(function(){return null;}):Promise.resolve(null);}
  function push(list){
    return ready().then(function(){
      if(!sb)return undefined;
      return sessUser().then(function(u){
        if(!u)return undefined;
        return sb.auth.updateUser({data:{fx_saves:list}}).then(function(r){return r&&r.error?Promise.reject(r.error):undefined;});
      });
    }).catch(function(e){try{console.warn('fxAuth.push failed',e);}catch(_){}});
  }
  function pull(){
    return ready().then(function(){
      if(!sb)return null;
      return sb.auth.getUser().then(function(r){
        var u=r&&r.data&&r.data.user;
        return u&&u.user_metadata&&u.user_metadata.fx_saves?u.user_metadata.fx_saves:null;
      }).catch(function(){return null;});
    });
  }
  function pushMeta(key,list){
    return ready().then(function(){
      if(!sb)return undefined;
      return sessUser().then(function(u){
        if(!u)return undefined;
        var d={};d[key]=list;
        return sb.auth.updateUser({data:d}).then(function(r){return r&&r.error?Promise.reject(r.error):undefined;});
      });
    }).catch(function(e){try{console.warn('fxAuth.pushMeta failed',e);}catch(_){}});
  }
  function pullMeta(key){
    return ready().then(function(){
      if(!sb)return null;
      return sb.auth.getUser().then(function(r){
        var u=r&&r.data&&r.data.user;
        return u&&u.user_metadata&&u.user_metadata[key]?u.user_metadata[key]:null;
      }).catch(function(){return null;});
    });
  }
  window.fxAuth={
    ready:ready,
    enabled:function(){return enabled;},
    user:function(){return user;},
    on:function(f){subs.push(f);ready().then(function(s){if(!s)f(null);});return f;},
    signIn:function(email,pw){return sb?sb.auth.signInWithPassword({email:email,password:pw}):Promise.reject(new Error('not ready'));},
    signUp:function(email,pw){return sb?sb.auth.signUp({email:email,password:pw}):Promise.reject(new Error('not ready'));},
    reset:function(email){return sb?sb.auth.resetPasswordForEmail(email,{redirectTo:location.origin+'/auth.html'}):Promise.reject(new Error('not ready'));},
    signOut:function(){return sb?sb.auth.signOut():Promise.resolve();},
    setPassword:function(pw){return sb?sb.auth.updateUser({password:pw}):Promise.reject(new Error('not ready'));},
    token:function(){return sb?sb.auth.getSession().then(function(g){return g&&g.data&&g.data.session?g.data.session.access_token:null;}):Promise.resolve(null);},push:push,pull:pull,pushMeta:pushMeta,pullMeta:pullMeta
  };
})();
