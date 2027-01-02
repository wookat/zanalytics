((w,d)=>{
if(!w||!d||w.__ZL_TEL__)return;w.__ZL_TEL__=1;
let s=d.currentScript||d.querySelector("script[data-project]"),ga=(e,a)=>e?(e.getAttribute(a)||"").trim():"",g=a=>ga(s,"data-"+a),p=g("project");if(!p)return;
let L=w.location,N=w.navigator||{},on=(t,e,f,o)=>t.addEventListener(e,f,o),sl=(v,n)=>String(v||"").trim().slice(0,n),now=Date.now,R=Math.round,tf=f=>{try{return f();}catch{}},lp=()=>L.pathname||"/",isO=x=>x&&typeof x==="object";
let pf=g("platform")||"web",st=g("mode").toLowerCase()==="strict",ac=g("autocapture")!=="0",ce=g("errors")==="1";
if(g("respect-dnt")==="1"&&N.doNotTrack==="1")return;
let ep=g("api")||g("endpoint")||tf(()=>{let u=new URL(s.src||"",L.href);return u.pathname.startsWith("/z/")?u.origin+"/z/e":"";})||"__INGEST_ORIGIN__/z/e";
let rnd=()=>(now().toString(36)+Math.random().toString(36).slice(2,10)).slice(0,16),sid="",aid="",cp=lp(),t0=now(),sr=0,ms=0,lcp=0,cls=0,ec=0,qb=[],qt=0,r0="";
let sv=(k,v,m)=>tf(()=>{let b=m?w.localStorage:w.sessionStorage;v=v||b.getItem(k)||rnd();b.setItem(k,v);return v;});
sid=sv("_zl_sid",0,0)||rnd();st||(aid=sv("_zl_aid",0,1)||"");
let ua=N.userAgent||"",dv=/ipad|tablet|playbook|silk/i.test(ua)?"tablet":/mobi|android|iphone|ipod/i.test(ua)?"mobile":"desktop";
r0=tf(()=>{let u=d.referrer&&new URL(d.referrer);return u&&u.hostname!==L.hostname?u.hostname.toLowerCase():"";})||"";
let sp=new URLSearchParams(L.search),u0=k=>sr?"":sl(sp.get("utm_"+k),64),ct="text/plain;charset=UTF-8";
let post=b=>tf(()=>{if(N.sendBeacon&&N.sendBeacon(ep,new Blob([b],{type:ct})))return;w.fetch&&w.fetch(ep,{method:"POST",body:b,keepalive:1,mode:"cors",credentials:"omit",headers:{"content-type":ct}}).catch(()=>{});});
let fl=()=>{qt&&(clearTimeout(qt),qt=0);if(!qb.length)return;let b=qb.splice(0,10);post(JSON.stringify(b.length===1?b[0]:{events:b}));qb.length&&fl();};
let enq=(o,im)=>{o.project=p;o.sid=sid;o.platform=pf;o.device=dv;aid&&!o.aid&&(o.aid=aid);o.path||(o.path=lp().slice(0,240));qb.push(o);im||qb.length>=10?fl():qt||(qt=setTimeout(fl,150));};
let pv=np=>{cp=(np||lp()).split("?")[0].slice(0,240);t0=now();ms=0;enq({event:"pageview",path:cp,referrer:sr?"":r0,utm_source:u0("source"),utm_medium:u0("medium"),utm_campaign:u0("campaign")});sr=1;};
let lv=()=>{let dt=now()-t0;if(dt<400||dt>18e5)return;t0=now();let pr={};ms&&(pr.max_scroll=ms);lcp&&(pr.lcp_ms=R(lcp));cls&&(pr.cls=R(cls*1e3)/1e3);enq({event:"leave",path:cp,duration_ms:dt,props:Object.keys(pr).length?pr:void 0},1);};
let tr=(ev,pr)=>{let n=sl(ev,48);n&&enq({event:n,props:isO(pr)?pr:void 0});};
let hl=x=>{let h=2166136261,i=0;for(;i<x.length;i++)h=Math.imul(h^x.charCodeAt(i),16777619);return(h>>>0).toString(36);};
let rst=()=>{sid=sv("_zl_sid",rnd(),0)||rnd();st||(aid=sv("_zl_aid",rnd(),1)||"",tf(()=>w.localStorage.removeItem("_zl_uh")));};
let idf=(u,pr,sg)=>{let id=sl(u,128);if(!id)return;st||tf(()=>{let b=w.localStorage,uh=hl(id),v=b.getItem("_zl_uh")||"";v&&v!==uh&&rst();b.setItem("_zl_uh",uh);});let o={event:"$identify",user_id:id};sg&&(o.user_sig=sl(sg,128));isO(pr)&&(o.traits=pr);enq(o,1);};
if(ac){
on(w,"scroll",()=>tf(()=>{let de=d.documentElement,pct=R(((w.scrollY||de.scrollTop||0)/Math.max(1,(de.scrollHeight||0)-w.innerHeight))*100),m=pct>=90?100:pct>=70?75:pct>=45?50:pct>=20?25:0;m>ms&&(ms=m);}),{passive:1});
on(d,"click",e=>tf(()=>{let el=e.target&&e.target.closest&&e.target.closest("[data-track],a[href]");if(!el)return;let dt=ga(el,"data-track");if(dt)return tr(dt,{label:sl(el.textContent,48)});let hr=ga(el,"href");if(hr.startsWith("http")){let lu=new URL(hr);lu.hostname!==L.hostname&&tr("$outbound_click",{host:lu.hostname,href:hr.slice(0,160)});}}),{passive:1});
let PO=w.PerformanceObserver,ob=(t,f)=>tf(()=>new PO(f).observe({type:t,buffered:1}));PO&&(ob("largest-contentful-paint",l=>{let e=l.getEntries();e.length&&(lcp=e[e.length-1].startTime||0);}),ob("layout-shift",l=>l.getEntries().forEach(e=>!e.hadRecentInput&&(cls+=e.value||0))));
}
ce&&on(w,"error",e=>ec<3&&(ec++,tr("$error",{msg:sl(e.message,140),src:sl(e.filename,120)})));
let op=w.history&&w.history.pushState;if(op)w.history.pushState=function(){let r=op.apply(this,arguments);lp()!==cp&&(lv(),pv(lp()));return r;};
on(w,"popstate",()=>lp()!==cp&&(lv(),pv(lp())));on(d,"visibilitychange",()=>d.visibilityState==="hidden"?lv():t0=now());on(w,"pagehide",lv);
w.zalizeTrack=tr;w.zalizeIdentify=idf;w.zalizeReset=rst;w.ZALIZE_TELEMETRY={project:p,endpoint:ep,track:tr,pageview:pv,identify:idf,reset:rst};pv(cp);
})(window,document);
