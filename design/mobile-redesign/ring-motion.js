/* One speed for every Ring transition. Loops (spinners, shimmer) and anything of 900ms or more
   (progress, countdowns, scripted demos) show passing time, so they keep their own length. */
(()=>{const MS=300,done=new WeakSet();
const tick=()=>{for(const a of document.getAnimations()){if(done.has(a))continue;done.add(a);
const e=a.effect;if(!e)continue;const t=e.getTiming();
const k=parseFloat(e.target&&getComputedStyle(e.target).getPropertyValue('--k'))||1;
if(t.iterations===Infinity||typeof t.duration!=='number'||t.duration<=1||t.duration>=900*k)continue;
e.updateTiming({duration:MS*k})}
requestAnimationFrame(tick)};tick()})();
