/* Coloured icons for things and destinations (DESIGN.md 6.10) and equal-width sibling buttons. */
(function(){
const MAP={"wifi":"antenna_bars","trash":"wastebasket","folder":"file_folder","home":"house","drive":"drive_disk","monitor":"desktop_computer","laptop":"laptop","phone":"phone_plain","image":"framed_picture","save":"inbox_tray","inbox":"inbox_tray","up":"outbox_tray","link":"link","key":"key","info":"information","sliders":"gear","power":"electric_plug","apps":"toolbox","updown":"transfers_plain","retry":"counterclockwise_arrows_button","search":"magnifying_glass_tilted_left","plus":"spiral_notepad","pencil":"memo","check":"check_mark_button","x":"cross_mark","list":"clipboard","grid":"card_index_dividers","move":"open_file_folder","open":"window","pause":"pause_button","qr":"mobile_phone_with_arrow","copy":"bookmark_tabs","invert":"recycling_symbol","share":"satellite_antenna","cut":"wrench","zip":"package"};
// icons the page draws itself, matched by a piece of their path
const RAW=[['M6 8a6 6 0 01','bell'],['width="14" height="12"','film_frames'],['width="18" height="16"','hourglass_not_done'],['width="16" height="10"','electric_plug'],['M12 3l10 18H2','warning'],['M12 3l2.7 5.6','star'],['M16 18l6-6','scroll'],['cx="12" cy="12" r="9"','stopwatch'],['M12 19V5','transfers_plain']];
// leading icon of a row, tile, tab or shortcut; controls and button icons are left alone
const LEAD='.z-row>.l,.z-row>.th,.z-acts>span,.z-nav>span,.z-hd,.nav .ic,.ico:not(.big),.rw,.ps-li,.tgrid .tile,.rg-card .it,.row>.lead';
const CONTROL=['back','right','down','more'];
let names;
const nameOf=v=>{
  if(!names){names=new Map();for(const k in P){const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.innerHTML=P[k];names.set(s.innerHTML,k)}}
  const h=v.innerHTML;if(names.has(h))return names.get(h);const r=RAW.find(x=>h.includes(x[0]));return r&&'/'+r[1];
};
function icons(){
  for(const box of document.querySelectorAll(LEAD))if(box.closest('.scr'))
    for(const v of box.querySelectorAll('svg[viewBox="0 0 24 24"]')){
      const n=nameOf(v);if(!n||CONTROL.includes(n))continue;
      if(box.matches('.z-hd')&&n!=='monitor')continue;
      // in a row only the first element leads; a later icon is a control
      if(box.matches('.rw,.ps-li,.rg-card .it')){let a=v;while(a.parentElement!==box)a=a.parentElement;if(a!==box.firstElementChild)continue}
      const f=n[0]==='/'?n.slice(1):MAP[n];if(!f)continue;
      const i=new Image(),s=+v.getAttribute('width')||22;i.src='emoji/'+f+'.svg';i.width=i.height=s;i.alt='';i.className='e';i.style.flex='none';v.replaceWith(i);
    }
}
function sizes(){
  for(const p of new Set([...document.querySelectorAll('.scr .btn,.scr .z-sm')].map(b=>b.parentElement))){
    const row=[...p.children].filter(c=>c.matches('.btn,.z-sm')&&c.offsetWidth);
    if(row.length<2||row.some(c=>c.offsetTop!==row[0].offsetTop)||row[0].dataset.eq)continue;
    const w=Math.max(...row.map(c=>c.offsetWidth)),h=Math.max(...row.map(c=>c.offsetHeight));
    for(const c of row){c.dataset.eq=1;c.style.boxSizing='border-box';c.style.flex='0 0 '+w+'px';c.style.width=w+'px';c.style.height=h+'px';c.style.justifyContent='center'}
  }
}
// short wording (DESIGN.md 9) for strings that come from screens.js, which stays as the original
const TEXT=new Map([["No computers found on this Wi-Fi.","No computers on this Wi-Fi."],["Scan the Pair a phone code.","Scan the computer’s code."],["The request waits for 2 minutes","Expires in 2 minutes"],["Login failed: wrong username or password","Wrong username or password"],["Allow this phone on your computer","Allow it on your computer"],["Type this number on the computer:","Type this on the computer:"],["The request waits for 2 minutes","Expires in 2 minutes"],["Login failed: wrong username or password","Wrong username or password"],["Not reachable · Mum lets you see and save","Not reachable · see, save"],["Anyone with the link can download Budget 2026.xlsx until it stops working. Studio PC has to be on.","Anyone with the link downloads."],["From Studio PC · same as the computer","Same as Studio PC"],["Send files here from your phone, or make a folder.","Send files or add folder."],["RFE can wake it through Studio PC, which is on the same network. It usually takes under a minute.","Studio PC can wake it."],["Kept on this phone from Workshop PC","Kept from Workshop PC"],["Studio PC stopped answering 40 seconds ago.","No answer for 40 seconds."],["Your transfer is paused and will carry on by itself when it is back.","Transfer resumes by itself."],["Old ThinkPad answered with a different identity","Old ThinkPad’s identity changed"],["This happens after RFE is reinstalled on it. It can also mean another computer is pretending to be it. RFE stopped before sending anything.","Reinstall or impostor. Nothing sent."],["If you reinstalled RFE yourself, add the computer again. Otherwise leave it until you have checked.","Reinstalled it? Add it again."]]);
function words(){
  for(const e of document.querySelectorAll('.scr *')){
    if(e.closest('svg'))continue;const t=TEXT.get(e.textContent.trim().replace(/\s+/g,' '));
    if(t&&e.textContent!==t&&![...e.children].some(c=>c.matches('div,button,a,img,svg,input')))e.textContent=t;
  }
}
// owner's picks for phone and transfers, also over the pictures screens.js draws
const SWAP={computer_disk:'drive_disk',musical_notes:'audio_bars',mobile_phone:'phone_plain',updown_arrow:'transfers_plain',up_down_arrow:'transfers_plain'};
function swap(){
  for(const i of document.querySelectorAll('.scr img')){
    if(/drive_disk\.svg$/.test(i.getAttribute('src')||'')&&/account server/i.test(i.parentElement.parentElement.textContent))i.src='emoji/account_shield.svg';const m=(i.getAttribute('src')||'').match(/(mobile_phone|updown_arrow|up_down_arrow|musical_notes|computer_disk)\.svg$/);if(!m)continue;
    // the account server row is not a disk
    const acc=m[1]==='computer_disk'&&/account server/i.test(i.parentElement.parentElement.textContent);
    i.src='emoji/'+(acc?'account_shield':SWAP[m[1]])+'.svg'}
}
// no phone manages other phones (owner, 2026-12-07): drop the entry screens.js still draws
function noPhones(){for(const a of document.querySelectorAll('.scr .menu a'))if(a.textContent.trim()==='Phones with access')a.remove()}
// the sample disk's name (owner, 2026-12-07), also where screens.js writes it
function rename(){
  for(const s of document.querySelectorAll('.scr')){const w=document.createTreeWalker(s,NodeFilter.SHOW_TEXT);for(let n;(n=w.nextNode());)if(n.nodeValue.includes('Media drive'))n.nodeValue=n.nodeValue.replaceAll('Media drive','Storage Drive')}
}
// lines the owner deleted (2026-12-07): each only repeated its screen
const GONE=new Set(["RFE must be running there.","Scan the computer’s code.","Use your existing account.","Create account and pair.","Use another computer’s account.","Deleted items appear here.","Saved and sent files appear.","Pick one on Home.","Keeps going if you leave.","Android picks the exact time.","Studio PC checks each.","Try every computer."]);
function drop(){for(const e of document.querySelectorAll('.scr *'))if(!e.closest('svg')&&GONE.has(e.textContent.trim().replace(/\s+/g,' '))&&![...e.children].some(c=>c.matches('div,button,a,img,svg,input')))e.remove()}
let q=0;const later=()=>{if(!q)q=requestAnimationFrame(()=>{q=0;words();drop();rename();noPhones();icons();swap();sizes()})};
addEventListener('load',later);document.fonts&&document.fonts.ready.then(later);
new MutationObserver(later).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['data-s']});
later();
})();
