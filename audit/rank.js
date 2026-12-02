
(function(){
const H=id=>document.getElementById(id);let data=null,tab='leaderboard',watchTimer=null,liveSpectatorCode='';
const tabs=[['profile','👤 پروفایل'],['leaderboard','🏆 رتبه‌ها'],['missions','🎯 مأموریت'],['tournaments','⚔️ تورنمنت'],['archive','🎬 آرشیو'],['watch','👁 تماشا'],['honors','♛ افتخارات']];
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function ensure(){let r=H('mafiaProgressHub');if(r)return r;r=document.createElement('section');r.id='mafiaProgressHub';r.className='mafia-hub hidden';r.innerHTML='<div class="mafia-hub-shell"><button class="hub-action" onclick="closeMafiaHub()">← بازگشت</button><header class="mafia-hub-head"><div class="hub-crown">♛</div><h2>تالار افتخارات MAFIA MAN</h2><small>THE CITY NEVER SLEEPS</small></header><nav class="mafia-hub-nav" id="mafiaHubNav"></nav><div id="mafiaHubContent" class="hub-section" aria-live="polite">در حال دریافت اطلاعات...</div></div>';document.body.append(r);return r}
async function req(a,b={}){if(!userId)throw Error('ابتدا وارد حساب کاربری شو.');const r=await callSocial(a,b);if(!r?.success)throw Error(r?.message||'ارتباط با سرور ناموفق بود.');return r}
window.openMafiaHub=async function(t='leaderboard'){tab=t;['mainMenu','entry','game'].forEach(id=>H(id)?.classList.add('hidden'));document.body.classList.add('menu-subpage-open');ensure().classList.remove('hidden');await load()};
window.closeMafiaHub=function(){H('mafiaProgressHub')?.classList.add('hidden');H('mainMenu')?.classList.remove('hidden');document.body.classList.remove('menu-subpage-open')};
async function load(){const c=H('mafiaHubContent');c.textContent='در حال دریافت اطلاعات از سرور...';try{data=await req('getProgressHub');render()}catch(e){c.textContent='دریافت اطلاعات ممکن نشد: '+e.message}}
function render(){if(watchTimer){clearInterval(watchTimer);watchTimer=null}const n=H('mafiaHubNav'),c=H('mafiaHubContent');n.replaceChildren();tabs.forEach(([k,l])=>{const b=document.createElement('button');b.textContent=l;b.classList.toggle('active',tab===k);b.onclick=()=>{tab=k;render()};n.append(b)});({profile:profile,leaderboard:rank,missions:missions,tournaments:tournaments,archive:archive,watch:watch,honors:honors}[tab]||rank)(c);if(tab==='watch')watchTimer=setInterval(()=>{if(tab==='watch'){refreshLiveGames();if(liveSpectatorCode)loadSpectator(liveSpectatorCode)}},12000)}
function profile(c){
 const p=data.myProfile;
 c.innerHTML='<h3>👤 پروفایل بازیکن</h3>';
 if(!p){c.insertAdjacentHTML('beforeend','<p class="hub-empty">برای این حساب هنوز پروفایل آماری ثبت نشده است. پس از تکمیل اولین بازی، آمار اینجا نمایش داده می‌شود.</p>');return}
 const cards=[['سطح',p.level],['امتیاز تجربه',Number(p.xp||0).toLocaleString('fa-IR')],['رتبه کلی',p.rank?('#'+p.rank):'—'],['بازی‌ها',p.gamesPlayed],['پیروزی',p.wins],['شکست',p.losses]];
 const grid=document.createElement('div');grid.className='hub-honors';
 cards.forEach(([label,value])=>{const item=document.createElement('div');item.className='hub-honor';const title=document.createElement('b');title.textContent=label;const val=document.createElement('small');val.textContent=String(value);item.append(title,val);grid.append(item)});
 const name=document.createElement('h3');name.textContent=p.username||userName||'بازیکن';c.append(name,grid);
 const next=Math.max(0,Number(p.level||1)*250-Number(p.xp||0));
 const note=document.createElement('p');note.className='hub-muted';note.textContent=next?next.toLocaleString('fa-IR')+' XP تا سطح بعدی':'سطح جدید آماده است';c.append(note);
}
function rank(c){c.innerHTML='<h3>🏆 لیگ بازیکنان</h3><p class="hub-muted">رتبه بر اساس XP و سپس تعداد برد.</p>';if(!data.leaderboard.length)c.insertAdjacentHTML('beforeend','<p class="hub-empty">هنوز آمار رتبه‌بندی ثبت نشده است.</p>');data.leaderboard.forEach(p=>c.insertAdjacentHTML('beforeend','<div class="hub-row"><span class="hub-rank">'+p.rank+'</span><div class="hub-row-main"><strong>'+esc(p.username)+'</strong><small>سطح '+p.level+' · '+p.wins+' برد از '+p.gamesPlayed+' بازی · '+p.xp+' XP</small></div><span class="hub-badge">'+(p.rank<=3?'نخبه':'لیگ')+'</span></div>'))}
function missions(c){
  c.innerHTML='<h3>🎯 مأموریت‌های روزانه</h3><p class="hub-muted">با بازی و مشارکت روزانه سکه واقعی کیف پول دریافت کن.</p><div class="hub-row"><div class="hub-row-main"><strong>موجودی کیف پول</strong><small>'+Number(data.wallet?.balance||0).toLocaleString('fa-IR')+' سکه</small></div><span class="hub-badge">کیف پول</span></div>';
  const claimed=new Set(data.claimedMissionIds||[]);
  data.missions.forEach(m=>{
    const pct=Math.min(100,Math.round(m.progress/m.target*100));
    const done=claimed.has(m.id),ready=m.progress>=m.target;
    const row=document.createElement('div');row.className='hub-row';
    const main=document.createElement('div');main.className='hub-row-main';
    const title=document.createElement('strong');title.textContent=m.title;
    const info=document.createElement('small');info.textContent=m.progress+' از '+m.target+' · پاداش '+m.reward+' سکه';
    const bar=document.createElement('div');bar.className='hub-progress';
    const fill=document.createElement('span');fill.style.width=pct+'%';bar.append(fill);
    main.append(title,info,bar);
    const action=document.createElement('button');action.className='hub-action '+(ready&&!done?'primary':'');
    action.textContent=done?'دریافت شد':ready?'دریافت پاداش':'در جریان';
    action.disabled=!ready||done;
    action.onclick=async()=>{
      action.disabled=true;action.textContent='در حال دریافت...';
      try{const r=await req('claimHubMission',{missionId:m.id});alert(r.message||'پاداش دریافت شد.');await load()}
      catch(e){action.disabled=false;action.textContent='دریافت پاداش';alert(e.message)}
    };
    row.append(main,action);c.append(row);
  });
}function tournaments(c){
 c.innerHTML='<h3>⚔️ مسابقات و تورنمنت‌ها</h3><label>نام مسابقه</label><input id="htName" maxlength="80" placeholder="جام شب طلایی"><label>توضیحات</label><textarea id="htDesc" maxlength="300" rows="2"></textarea><label>ظرفیت</label><select id="htCap"><option>8</option><option selected>16</option><option>32</option><option>64</option></select><button class="hub-action primary" id="htCreate">ساخت تورنمنت</button><p id="htMsg" class="hub-muted"></p><h3>مسابقات</h3><div id="htList"></div><div id="htBracket"></div>';
 H('htCreate').onclick=async()=>{try{const r=await req('createHubTournament',{name:H('htName').value,description:H('htDesc').value,maxPlayers:Number(H('htCap').value),playerName:userName});H('htMsg').textContent=r.message;await load()}catch(e){H('htMsg').textContent=e.message}};
 const list=H('htList');if(!data.tournaments.length)list.textContent='هنوز مسابقه‌ای ساخته نشده است.';
 data.tournaments.forEach(t=>{
  const d=document.createElement('article');d.className='hub-tournament-card';
  const title=document.createElement('strong');title.textContent=t.name;
  const p=document.createElement('p');p.className='hub-muted';const status=t.status==='open'?'ثبت‌نام آزاد':t.status==='in_progress'?'در حال برگزاری':t.status==='completed'?'پایان یافته':'متوقف';p.textContent=(t.description||'مسابقه آزاد')+' · ظرفیت '+t.maxPlayers+' · '+status;
  const joined=data.myTournamentIds.includes(t.$id);
  const b=document.createElement('button');b.className='hub-action';b.textContent=joined?'ثبت‌نام شده‌ای':'شرکت در مسابقه';b.disabled=joined||t.status!=='open';b.onclick=async()=>{try{await req('joinHubTournament',{tournamentId:t.$id,playerName:userName});await load()}catch(e){alert(e.message)}};
  const detail=document.createElement('button');detail.className='hub-action';detail.textContent='مشاهده جدول و شرکت‌کنندگان';detail.onclick=()=>showTournamentBracket(t);
  d.append(title,p,b,detail);list.append(d);
 });
}
async function showTournamentBracket(t){
 const root=H('htBracket');root.textContent='در حال دریافت جدول مسابقات...';
 try{
  const r=await req('listHubTournamentMembers',{tournamentId:t.$id});root.replaceChildren();
  const title=document.createElement('h3');title.textContent='جدول '+t.name;root.append(title);
  const members=document.createElement('p');members.className='hub-muted';members.textContent='شرکت‌کنندگان: '+r.members.length+'/'+t.maxPlayers;root.append(members);
  if(t.ownerId===userId&&t.status==='open'){
   const start=document.createElement('button');start.className='hub-action primary';start.textContent='آغاز تورنمنت و قرعه‌کشی';start.onclick=async()=>{try{const result=await req('startHubTournament',{tournamentId:t.$id});alert(result.message);await load();const updated=data.tournaments.find(x=>x.$id===t.$id)||t;showTournamentBracket(updated)}catch(e){alert(e.message)}};root.append(start);
  }
  if(!r.matches?.length){const list=document.createElement('div');list.className='hub-muted';list.textContent='جدول حذفی پس از آغاز مسابقه ساخته می‌شود.';root.append(list)}
  const rounds=[...new Set((r.matches||[]).map(m=>m.roundNumber))].sort((a,b)=>a-b);
  rounds.forEach(round=>{
   const heading=document.createElement('h4');heading.textContent='دور '+round;root.append(heading);
   r.matches.filter(m=>m.roundNumber===round).forEach(m=>{
    const card=document.createElement('article');card.className='hub-tournament-card';
    const matchup=document.createElement('p');matchup.textContent=m.playerAName+'  VS  '+(m.playerBName||'استراحت');card.append(matchup);
    const result=document.createElement('small');result.className='hub-muted';result.textContent=m.status==='completed'?'برنده: '+m.winnerName:'در انتظار ثبت نتیجه';card.append(result);
    if(m.status==='pending'&&t.ownerId===userId){
     [ [m.playerAId,m.playerAName],[m.playerBId,m.playerBName] ].filter(x=>x[0]).forEach(([id,name])=>{
      const win=document.createElement('button');win.className='hub-action';win.textContent='ثبت برنده: '+name;win.onclick=async()=>{try{const out=await req('reportHubTournamentMatch',{tournamentId:t.$id,matchId:m.$id,winnerId:id});alert(out.message);await load();const refreshed=data.tournaments.find(x=>x.$id===t.$id)||t;showTournamentBracket(refreshed)}catch(e){alert(e.message)}};card.append(win);
     });
    }
    root.append(card);
   });
  });
  if(r.tournament.status==='completed'){const done=document.createElement('p');done.className='hub-badge';done.textContent='تورنمنت به پایان رسید';root.append(done)}
 }catch(e){root.textContent='دریافت جدول ناموفق بود: '+e.message}
}
function archive(c){c.innerHTML='<h3>🎬 آرشیو بازی‌ها</h3><p class="hub-muted">خلاصه نتیجه بازی‌های ثبت‌شده شما.</p>';const rows=data.activities.filter(a=>a.type==='game_result');if(!rows.length)c.insertAdjacentHTML('beforeend','<p class="hub-empty">پس از پایان بازی، خلاصه آن اینجا ثبت می‌شود.</p>');rows.forEach(a=>{let p={};try{p=JSON.parse(a.payload||'{}')}catch(e){}c.insertAdjacentHTML('beforeend','<div class="hub-row"><span class="hub-rank">♛</span><div class="hub-row-main"><strong>'+esc(a.title)+'</strong><small>'+esc(p.winnerLabel||'نتیجه ثبت‌شده')+' · '+new Date(a.createdAt).toLocaleString('fa-IR')+'</small></div><span class="hub-badge">'+(p.won?'پیروزی':'پایان')+'</span></div>')})}
function watch(c){
 c.innerHTML='<h3>👁 تماشای زنده بازی‌ها</h3><p class="hub-muted">فهرست اتاق‌های در حال بازی و وضعیت عمومی بازیکنان؛ اطلاعات نقش‌ها و رأی‌های مخفی نمایش داده نمی‌شود.</p><button class="hub-action primary" id="watchRefresh">به‌روزرسانی</button><div id="liveGamesList" class="hub-live-list">در حال جست‌وجوی بازی‌های فعال...</div><div id="spectatorPanel"></div>';
 H('watchRefresh').onclick=refreshLiveGames;refreshLiveGames();
}
async function refreshLiveGames(){
 const root=H('liveGamesList');if(!root)return;
 try{
  const r=await req('listLiveGames');root.replaceChildren();
  if(!r.rooms?.length){root.textContent='در حال حاضر بازی عمومی فعالی برای تماشا وجود ندارد.';return}
  r.rooms.forEach(room=>{
   const card=document.createElement('article');card.className='hub-tournament-card';
   const title=document.createElement('strong');title.textContent='اتاق '+room.roomcode;
   const info=document.createElement('p');info.className='hub-muted';info.textContent='گرداننده: '+room.hostName+' · '+room.playerCount+'/'+room.maxPlayers+' بازیکن · مرحله: '+room.phase;
   const b=document.createElement('button');b.className='hub-action';b.textContent='مشاهده وضعیت زنده';b.onclick=()=>loadSpectator(room.roomcode);
   card.append(title,info,b);root.append(card);
  });
 }catch(e){root.textContent='دریافت فهرست بازی‌ها ناموفق بود: '+e.message}
}
async function loadSpectator(roomcode){
 liveSpectatorCode=roomcode;
 const panel=H('spectatorPanel');if(!panel)return;panel.textContent='در حال دریافت وضعیت اتاق...';
 try{
  const r=await req('getSpectatorSnapshot',{roomcode});const room=r.room;panel.replaceChildren();
  const title=document.createElement('h3');title.textContent='وضعیت زنده اتاق '+room.roomcode+' · '+room.phase;panel.append(title);
  const info=document.createElement('p');info.className='hub-muted';info.textContent=room.playerCount+'/'+room.maxPlayers+' بازیکن';panel.append(info);
  room.players.forEach(p=>{
   const line=document.createElement('div');line.className='hub-row';
   const main=document.createElement('div');main.className='hub-row-main';
   const name=document.createElement('strong');name.textContent=(p.host?'♛ ':'')+p.name;
   const state=document.createElement('small');state.textContent=p.alive?'در بازی':'حذف شده';
   main.append(name,state);line.append(main);panel.append(line);
  });
  const update=document.createElement('button');update.className='hub-action';update.textContent='تازه‌سازی وضعیت';update.onclick=()=>loadSpectator(roomcode);panel.append(update);
 }catch(e){panel.textContent=e.message}
}
function honors(c){const rows=data.leaderboard;const best=k=>rows.slice().sort((a,b)=>Number(b[k]||0)-Number(a[k]||0))[0];const w=best('wins'),x=best('xp'),g=best('gamesPlayed');c.innerHTML='<h3>♛ تالار افتخارات</h3><div class="hub-honors"><div class="hub-honor"><b>سلطان پیروزی</b><small>'+esc(w?.username||'ثبت نشده')+'</small></div><div class="hub-honor"><b>برترین XP</b><small>'+esc(x?.username||'ثبت نشده')+'</small></div><div class="hub-honor"><b>پرتلاش‌ترین</b><small>'+esc(g?.username||'ثبت نشده')+'</small></div></div><h3>♛ خاندان‌های برتر</h3>';if(!data.families?.length){c.insertAdjacentHTML('beforeend','<p class="hub-empty">هنوز امتیاز خانوادگی ثبت نشده است.</p>');return}data.families.forEach(f=>c.insertAdjacentHTML('beforeend','<div class="hub-row"><span class="hub-rank">'+f.rank+'</span><div class="hub-row-main"><strong>'+esc(f.name)+' ['+esc(f.tag)+']</strong><small>'+f.memberCount+' عضو · '+f.score+' امتیاز خاندان</small></div><span class="hub-badge">خاندان</span></div>'))}
const old=window.renderVictoryPanel,recorded=new Set();
if(typeof old==='function')window.renderVictoryPanel=function(room){old.apply(this,arguments);if(!room||!(room.status==='finished'||room.currentphase==='finished')||!userId||!currentRoom)return;const ref=currentRoom+':'+userId;if(recorded.has(ref))return;recorded.add(ref);const mafia=['godfather','mafia','negotiator','recruited_mafia'].includes(myRole),ind=myRole==='independent';const won=(room.winner==='mafia'&&mafia)||(room.winner==='citizens'&&!mafia&&!ind)||(room.winner==='independent'&&ind);req('recordHubEvent',{type:'game_result',referenceId:ref,title:'بازی '+currentRoom,payload:{roomcode:currentRoom,winner:room.winner,winnerLabel:room.winner==='mafia'?'پیروزی مافیا':room.winner==='citizens'?'پیروزی شهروندان':room.winner==='independent'?'پیروزی مستقل':'بدون برنده',won,role:myRole}}).catch(e=>console.warn('Match result:',e))};
})();

/* MAFIA MAN daily lucky wheel */
window.openLuckyWheel=function(){
 const id='mafiaLuckyWheel';let root=document.getElementById(id);
 if(!root){root=document.createElement('div');root.id=id;root.className='lucky-wheel-overlay';root.innerHTML='<section class="lucky-wheel-card" role="dialog" aria-modal="true" aria-label="گردونه شانس"><div style="font-size:27px;color:#e7c477">♛</div><h2>گردونه شانس خانواده</h2><p>هر روز یک‌بار شانس خودت را امتحان کن</p><div class="lucky-wheel-stage"><div class="lucky-wheel-pointer"></div><div class="lucky-wheel-disc" id="luckyWheelDisc"></div><div class="lucky-wheel-labels" id="luckyWheelLabels"><span style="transform:rotate(0deg)">نشان طلایی</span><span style="transform:rotate(45deg)">سایه شب</span><span style="transform:rotate(90deg)">لقب مرموز</span><span style="transform:rotate(135deg)">چشم عقاب</span><span style="transform:rotate(180deg)">نشان خاندان</span><span style="transform:rotate(225deg)">سلطان شب</span><span style="transform:rotate(270deg)">بخت بلند</span><span style="transform:rotate(315deg)">افسانه مافیا</span></div><div class="lucky-wheel-center">♛</div></div><div class="lucky-wheel-result" id="luckyWheelResult">آماده‌ای؟</div><button class="wide lucky-wheel-spin" id="luckyWheelSpin" type="button" onclick="spinLuckyWheel()">چرخاندن گردونه</button><button class="wide secondary lucky-wheel-close" type="button" onclick="closeLuckyWheel()">بازگشت به بازی</button><p style="font-size:11px;margin-bottom:0">جوایز این نسخه نمایشی و افتخاری هستند و هنوز به کیف پول سکه اضافه نمی‌شوند.</p></section>';document.body.append(root);}
 root.classList.remove('hidden');root.style.display='grid';
 const key='mafiaManLuckyWheel:'+new Date().toISOString().slice(0,10);
 const used=localStorage.getItem(key);
 const btn=document.getElementById('luckyWheelSpin'),res=document.getElementById('luckyWheelResult');
 if(used){btn.disabled=true;btn.textContent='شانس امروز استفاده شده';res.textContent='جایزه امروز: '+used;}
 else{btn.disabled=false;btn.textContent='چرخاندن گردونه';res.textContent='آماده‌ای؟';}
 document.getElementById('luckyWheelDisc').style.transform='rotate(0deg)';
};
window.closeLuckyWheel=function(){const r=document.getElementById('mafiaLuckyWheel');if(r){r.style.display='none';}document.body.classList.remove('menu-subpage-open');};
window.spinLuckyWheel=function(){
 const key='mafiaManLuckyWheel:'+new Date().toISOString().slice(0,10);
 if(localStorage.getItem(key))return;
 const prizes=['نشان طلایی','سایه شب','لقب مرموز','چشم عقاب','نشان خاندان','سلطان شب','بخت بلند','افسانه مافیا'];
 const index=Math.floor(Math.random()*prizes.length),disc=document.getElementById('luckyWheelDisc');
 const btn=document.getElementById('luckyWheelSpin'),result=document.getElementById('luckyWheelResult');
 if(!disc||!btn||!result)return;
 btn.disabled=true;btn.textContent='در حال چرخش...';result.textContent='سرنوشتت در حال مشخص شدن است...';
 const angle=360*6+(360-index*45-22.5);
 disc.style.transform='rotate('+angle+'deg)';
 setTimeout(()=>{const prize=prizes[index];localStorage.setItem(key,prize);result.textContent='تبریک! جایزه تو: '+prize;btn.textContent='شانس امروز استفاده شد';},4900);
};

