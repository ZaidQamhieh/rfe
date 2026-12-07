/* State pages (a ring or graphic, its message, buttons; no list under it): the ring's centre sits 45% down the screen on every one. DESIGN.md "State pages". */
(function(){
const AT=.45;
const KINDS=[['.z-hero','.z-ring',b=>!after(b,'.z-card,.z-note,.z-lb')],['.d3 .big','.ico',()=>true],['.empty','.obj',b=>!after(b,'.row,.sec')],['.dRail > .cn',null,()=>true]];
const after=(el,sel)=>{for(let n=el.nextElementSibling;n;n=n.nextElementSibling)if(n.matches(sel))return true;return false};
const y=el=>{let v=0;for(;el;el=el.offsetParent)v+=el.offsetTop;return v};
function run(){
  for(const [block,ring,ok] of KINDS)for(const b of document.querySelectorAll(block)){
    const scr=b.closest('.scr'),r=ring?b.querySelector(ring):b;
    if(!scr||!r||!r.offsetHeight||!ok(b))continue;
    b.style.marginTop='';
    const end=b.lastElementChild||b,room=y(scr)+scr.offsetHeight-48-(y(end)+end.offsetHeight);
    const d=Math.min(scr.offsetHeight*AT-(y(r)-y(scr)+r.offsetHeight/2),room);
    if(d>0)b.style.marginTop=parseFloat(getComputedStyle(b).marginTop)+d+'px';
  }
}
let q=0;const later=()=>{if(!q)q=requestAnimationFrame(()=>{q=0;run()})};
addEventListener('load',later);document.fonts&&document.fonts.ready.then(later);
new MutationObserver(later).observe(document.documentElement,{childList:true,subtree:true});
later();
})();
