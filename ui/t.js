/* zanalytics v8.0 Zero-Cookie Anti-AdBlock Beacon */
(function(w,d){
if(!w||!d||w.__ZL_TEL__)return;w.__ZL_TEL__=1;
var s=d.currentScript||d.querySelector("script[data-project]"),p=s&&(s.getAttribute("data-project")||"").trim();if(!p)return;
var ep=(s.getAttribute("data-api")||s.getAttribute("data-endpoint")||"").trim(),pf=(s.getAttribute("data-platform")||"web").trim();
if(!ep){try{var u=new URL(s.src||"",w.location.href);ep=u.pathname.indexOf("/z/")===0?u.origin+"/z/e":"__INGEST_ORIGIN__/z/e";}catch(e){ep="__INGEST_ORIGIN__/z/e";}}
var sid="";try{sid=w.sessionStorage.getItem("_zl_sid")||(Date.now().toString(36)+Math.random().toString(36).slice(2,10)).slice(0,16);w.sessionStorage.setItem("_zl_sid",sid);}catch(e){sid=Math.random().toString(36).slice(2,14);}
var ua=(w.navigator&&w.navigator.userAgent)||"",dev=/ipad|tablet|playbook|silk/i.test(ua)?"tablet":/mobi|android|iphone|ipod/i.test(ua)?"mobile":"desktop",cp=w.location.pathname||"/",t0=Date.now(),sr=0;
var r0="";try{if(d.referrer){var ru=new URL(d.referrer);if(ru.hostname!==w.location.hostname)r0=ru.hostname.toLowerCase();}}catch(e){}
var q=new URLSearchParams(w.location.search),u0={s:(q.get("utm_source")||"").slice(0,64),m:(q.get("utm_medium")||"").slice(0,64),c:(q.get("utm_campaign")||"").slice(0,64)};
function send(o){try{var b=JSON.stringify(o);if(w.navigator&&w.navigator.sendBeacon&&w.navigator.sendBeacon(ep,new Blob([b],{type:"text/plain;charset=UTF-8"})))return;if(w.fetch)w.fetch(ep,{method:"POST",body:b,keepalive:1,mode:"cors",credentials:"omit",headers:{"content-type":"text/plain;charset=UTF-8"}}).catch(function(){});}catch(e){}}
function pv(np){cp=(np||w.location.pathname||"/").split("?")[0].slice(0,240);t0=Date.now();send({project:p,event:"pageview",path:cp,referrer:sr?"":r0,utm_source:sr?"":u0.s,utm_medium:sr?"":u0.m,utm_campaign:sr?"":u0.c,sid:sid,platform:pf,device:dev});sr=1;}
function lv(){var ms=Date.now()-t0;if(ms<400||ms>18e5)return;t0=Date.now();send({project:p,event:"leave",path:cp,sid:sid,platform:pf,device:dev,duration_ms:ms});}
function tr(ev,pr){var n=String(ev||"").trim().slice(0,48);if(n)send({project:p,event:n,path:(w.location.pathname||"/").slice(0,240),sid:sid,platform:pf,device:dev,props:pr&&typeof pr==="object"?pr:undefined});}
var op=w.history&&w.history.pushState;if(op)w.history.pushState=function(){var prev=w.location.pathname,r=op.apply(this,arguments);if(w.location.pathname!==prev){lv();pv(w.location.pathname);}return r;};
w.addEventListener("popstate",function(){if(w.location.pathname!==cp){lv();pv(w.location.pathname);}});
d.addEventListener("visibilitychange",function(){if(d.visibilityState==="hidden")lv();else t0=Date.now();});
w.addEventListener("pagehide",lv);w.zalizeTrack=tr;w.ZALIZE_TELEMETRY={project:p,endpoint:ep,track:tr,pageview:pv};pv(cp);
})(window,document);
