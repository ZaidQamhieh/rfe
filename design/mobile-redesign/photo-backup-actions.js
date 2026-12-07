/* Action buttons in the ten photo backup layouts: one filled style in every state, an icon says what changed. */
(()=>{
const bars='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 20v-4M10 20v-8M15 20V8M20 20V4"/></svg>';
const bolt='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>';
const warn='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l10 18H2zM12 10v5M12 18v.01"/></svg>';
const MAP={'Back up now':'up','Pause':'pause','Resume now':'play','Copy on mobile data once':bars,'Copy now anyway':bolt,
 'Try again':'retry','Retry':'retry','Retry all 3':'retry','See which':warn,'Open settings':'sliders','Choose albums':'image',
 'Turn on':'power','Set up photo backup':'plus','Continue':'right','Allow photos':'check','Start backup':'up',
 'See progress':'updown','Review 312 photos':'save'};
const css=document.createElement('style');
css.textContent='.pf button.pbb{display:inline-flex!important;align-items:center;justify-content:center;gap:8px}.pf button.cta.pbb{display:flex!important}'
+'.g .pf button.cta.gh2.pbb{background:var(--ac);color:var(--on-ac)}.g .pf button.chip.gh2.pbb{background:var(--ink);color:var(--paper);box-shadow:none}'
+'.pbi{display:grid;flex:none;animation:pbi calc(260ms*var(--k,1)) var(--ease,ease-out) both}@keyframes pbi{from{opacity:0;transform:scale(.4) rotate(-45deg)}}'
+'@media (prefers-reduced-motion:reduce){.pbi{animation:none}}';
document.head.append(css);
const deco=()=>{for(const b of document.querySelectorAll('.pf button')){
 if(b.querySelector('.pbi'))continue;const n=MAP[b.textContent.trim()];if(!n)continue;
 b.classList.add('pbb');b.insertAdjacentHTML('afterbegin','<span class="pbi" aria-hidden="true">'+(n[0]==='<'?n:ic(n,18))+'</span>')}};
new MutationObserver(deco).observe(document.body,{childList:true,subtree:true});deco();
})();
