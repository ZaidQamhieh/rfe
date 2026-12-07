/* Shared page shell: header, Dark / Slow / Reduced controls, phones with state chips, live progress. */
const RK={
 B:(cls,inner,extra)=>'<button type="button" class="'+cls+'" '+(extra||'')+'>'+inner+'</button>',
 I:(d,s=24,sw=1.8)=>'<svg width="'+s+'" height="'+s+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+sw+'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+d+'</svg>',
 page(cfg){
  document.title='RFE mobile · '+cfg.title;
  const main=document.querySelector('main');
  main.innerHTML='<header><h1>'+cfg.title+'</h1><p>'+cfg.intro+'</p></header><div class="rk-ctl"><label><input type="checkbox" id="dark">Dark</label><label><input type="checkbox" id="slow">Slow motion ×3</label><label><input type="checkbox" id="rmc">Reduced motion</label></div><div class="strip" id="strip"></div>';
  const strip=document.getElementById('strip');
  strip.innerHTML=cfg.variants.map((v,i)=>'<figure data-x="'+i+'"><div class="dev-wrap">'+screen('<div class="rk" data-s="'+v.states[0][0]+'">'+v.html()+'</div>')+'</div><figcaption><b>'+(i+1)+' · '+v.t+'</b><span class="d">'+v.d+'</span><span class="tm">'+v.time+'</span><div class="rk-chips" role="group" aria-label="Show state">'+v.states.map((s,j)=>'<button type="button" data-st="'+s[0]+'" aria-pressed="'+(j===0)+'">'+s[1]+'</button>').join('')+'</div></figcaption></figure>').join('');
  const set=(fig,s)=>{const r=fig.querySelector('.rk');r.dataset.s=s;fig.querySelectorAll('.rk-chips button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.st===s));const v=cfg.variants[+fig.dataset.x];if(v.on)v.on(r,s)};
  strip.addEventListener('click',e=>{const fig=e.target.closest('figure');if(!fig)return;const c=e.target.closest('.rk-chips button');if(c)return set(fig,c.dataset.st);
   const g=e.target.closest('[data-go]');if(g)return set(fig,g.dataset.go);
   const t=e.target.closest('[data-tg]');if(t){const r=fig.querySelector('.rk'),k=t.dataset.tg;if(k in r.dataset)delete r.dataset[k];else r.dataset[k]='1';const v=cfg.variants[+fig.dataset.x];if(v.tg)v.tg(r,k)}});
  document.getElementById('dark').onchange=e=>{document.body.classList.toggle('dk',e.target.checked);strip.querySelectorAll('.scr').forEach(s=>s.classList.toggle('dark',e.target.checked))};
  document.getElementById('slow').onchange=e=>document.body.classList.toggle('slow',e.target.checked);
  document.getElementById('rmc').onchange=e=>document.body.classList.toggle('rm',e.target.checked);
  /* live progress: any [data-prog="speed"] grows and loops while its phone is running */
  setInterval(()=>{if(document.body.classList.contains('rm'))return;strip.querySelectorAll('[data-prog]').forEach(el=>{const sp=+el.dataset.prog;let v=(parseFloat(el.dataset.v)||+el.dataset.from||10)+sp;if(v>100)v=+el.dataset.from||5;el.dataset.v=v;if(el.matches('.ring,.arc,.rg'))el.style.setProperty('--p',v);else el.style.width=v+'%';if(el.closest('.rk').dataset.paused)return;const t=el.closest('.rk').querySelector('[data-pct="'+(el.dataset.id||'')+'"]');if(t)t.textContent=Math.round(v)+'%'})},200);
  cfg.variants.forEach((v,i)=>{if(v.on){const f=strip.children[i];v.on(f.querySelector('.rk'),v.states[0][0])}});
 }};
