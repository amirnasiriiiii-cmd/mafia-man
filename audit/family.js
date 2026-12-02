
/* MAFIA MAN — original browser-synthesized mystery ambience (no external/copyrighted track) */
(function(){
  if(window.__mafiaMysteryMusicInstalled) return;
  window.__mafiaMysteryMusicInstalled=true;
  let ctx=null, master=null, musicBus=null, loopId=null, playing=false, step=0;
  let voices=[], drones=[];
  const melody=[293.66,349.23,440.00,392.00,329.63,293.66,261.63,329.63,392.00,440.00,523.25,440.00];
  const chords=[
    [146.83,174.61,220.00,261.63],
    [116.54,146.83,174.61,233.08],
    [87.31,130.81,174.61,220.00],
    [130.81,164.81,196.00,246.94]
  ];
  function tone(freq,when,duration,volume,type,cutoff,pan){
    const osc=ctx.createOscillator(), amp=ctx.createGain(), filter=ctx.createBiquadFilter();
    const stereo=ctx.createStereoPanner?ctx.createStereoPanner():null;
    osc.type=type||'sine'; osc.frequency.setValueAtTime(freq,when);
    filter.type='lowpass'; filter.frequency.setValueAtTime(cutoff||1200,when);
    filter.Q.value=0.55;
    amp.gain.setValueAtTime(0.0001,when);
    amp.gain.exponentialRampToValueAtTime(Math.max(0.0002,volume),when+Math.min(0.9,duration*.32));
    amp.gain.setTargetAtTime(0.0001,when+duration*.68,Math.max(.12,duration*.12));
    osc.connect(filter); filter.connect(amp);
    if(stereo){stereo.pan.value=pan||0;amp.connect(stereo);stereo.connect(musicBus)}
    else amp.connect(musicBus);
    osc.start(when); osc.stop(when+duration+1);
    voices.push(osc);
    osc.onended=()=>{voices=voices.filter(v=>v!==osc);try{osc.disconnect();filter.disconnect();amp.disconnect();if(stereo)stereo.disconnect()}catch(e){}};
  }
  function setupAudio(){
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC) throw new Error('مرورگر از پخش موسیقی پشتیبانی نمی‌کند.');
    if(ctx) return;
    ctx=new AC();
    master=ctx.createGain(); master.gain.value=0; master.connect(ctx.destination);
    musicBus=ctx.createGain(); musicBus.gain.value=.82; musicBus.connect(master);
    const low=ctx.createBiquadFilter(); low.type='lowpass'; low.frequency.value=260; low.Q.value=.6;
    const lowGain=ctx.createGain(); lowGain.gain.value=.22; low.connect(lowGain); lowGain.connect(musicBus);
    [55,82.41,110].forEach((hz,i)=>{
      const o=ctx.createOscillator(); o.type=i===2?'triangle':'sine'; o.frequency.value=hz;
      o.detune.value=(i-1)*5; o.connect(low); o.start(); drones.push(o);
    });
    const wobble=ctx.createOscillator(), wobbleGain=ctx.createGain();
    wobble.frequency.value=.065; wobbleGain.gain.value=42;
    wobble.connect(wobbleGain); wobbleGain.connect(low.frequency); wobble.start(); drones.push(wobble);
  }
  function playBar(){
    if(!playing||!ctx) return;
    const now=ctx.currentTime, chord=chords[Math.floor(step/4)%chords.length];
    // Warm cinematic string/Rhodes-style chord wash
    chord.forEach((hz,i)=>tone(hz,now+i*.075,4.1,.012,i%2?'triangle':'sine',850,i%2?.28:-.28));
    // Rounded sub pulse and a restrained modern noir heartbeat
    tone(chord[0]/2,now,1.5,.075,'sine',180,0);
    tone(chord[0]/2,now+1.45,1.2,.045,'sine',150,0);
    // Sparse glassy lead notes, never too bright
    const lead=melody[step%melody.length];
    tone(lead,now+.32,2.3,.018,'triangle',1800,step%2?.32:-.32);
    if(step%2===0) tone(lead*2,now+1.05,1.5,.006,'sine',2400,-.18);
    step++;
  }
  async function startMusic(){
    setupAudio();
    await ctx.resume();
    playing=true;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(.88,ctx.currentTime,2.2);
    if(loopId) clearInterval(loopId);
    step=0; playBar();
    loopId=setInterval(playBar,3200);
    syncMusicButton();
  }
  function stopMusic(){
    playing=false;
    if(loopId){clearInterval(loopId);loopId=null}
    if(ctx&&master){
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setTargetAtTime(.0001,ctx.currentTime,.7);
    }
    syncMusicButton();
  }
  function syncMusicButton(error){
    const button=document.getElementById('mafiaMusicToggle');
    if(!button) return;
    button.setAttribute('aria-pressed',playing?'true':'false');
    const label=button.querySelector('.music-label');
    if(label) label.textContent=error|| (playing?'موسیقی روشن':'موسیقی خاموش');
  }
  function install(){
    const button=document.getElementById('mafiaMusicToggle');
    if(button && button.dataset.musicBound!=='true'){
      button.dataset.musicBound='true';
      button.addEventListener('click',async()=>{
        try{if(playing) stopMusic(); else await startMusic()}
        catch(error){playing=false;syncMusicButton('پخش در دسترس نیست');console.warn('MAFIA MAN soundtrack:',error)}
      });
      syncMusicButton();
    }
    // Browsers, especially iPhone Safari, require a real user gesture before audio can start.
    // Start the soundtrack on the first interaction anywhere in the game; the settings switch can stop it.
    document.addEventListener('pointerdown',async(event)=>{
      if(event.target&&event.target.closest&&event.target.closest('#mafiaMusicToggle')) return;
      if(playing) return;
      try{await startMusic()}
      catch(error){console.warn('MAFIA MAN soundtrack:',error)}
    },{once:true,capture:true});
    document.addEventListener('keydown',async()=>{
      if(playing) return;
      try{await startMusic()}catch(error){console.warn('MAFIA MAN soundtrack:',error)}
    },{once:true,capture:true});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',install,{once:true});
  else install();
})();

/* SECRET FAMILIES - MAFIA MAN */
let familyState={families:[],mine:[]};
function ensureFamiliesPanel(){let p=$('familiesPanel');if(p)return p;p=document.createElement('section');p.id='familiesPanel';p.className='families-panel hidden';p.innerHTML='<div class="families-header"><button class="secondary" onclick="closeFamilies()">← بازگشت</button><div class="families-emblem">♛</div><div class="families-kicker">THE SECRET FAMILIES</div><h2>خانواده‌های مخفی</h2><p>قدرت در اتحاد است؛ قلمرو خودت را بساز.</p></div><div id="familyNotice" class="family-notice" role="status"></div><div class="family-create-card"><h3>♛ تأسیس خانواده جدید</h3><label>نام خانواده</label><input id="familyName" maxlength="28" placeholder="مثلاً خاندان شب"><label>نشان خانواده (۲ تا ۵ حرف انگلیسی)</label><input id="familyTag" maxlength="5" dir="ltr" placeholder="NOIR"><label>معرفی خانواده</label><textarea id="familyDescription" maxlength="240" rows="2" placeholder="هویت و قوانین خانواده..."></textarea><button class="wide family-gold-button" onclick="createFamilyFromForm()">ساخت خانواده</button></div><div class="family-join-card"><h3>🔑 پیوستن با کد دعوت</h3><div class="family-join-row"><input id="familyInviteCode" maxlength="12" dir="ltr" placeholder="کد دعوت"><button onclick="joinFamilyByCode()">پیوستن</button></div></div><h3 class="family-section-title">♜ خانواده‌های فعال</h3><div id="familyList" class="family-list"></div><div id="familyDetail" class="family-detail hidden"></div>';($('app')||document.body).appendChild(p);return p}
function familyNotice(m,e){const n=$('familyNotice');if(n){n.textContent=m||'';n.classList.toggle('is-error',!!e)}}
async function familyRequest(action,data={}){return callFunction(CFG.socialFunction,{action,...data})}
async function openFamilies(){if(!userId){say('ابتدا وارد حساب کاربری شو.');return}$('mainMenu')?.classList.add('hidden');$('entry')?.classList.add('hidden');$('game')?.classList.add('hidden');document.body.classList.add('menu-subpage-open');ensureFamiliesPanel().classList.remove('hidden');familyNotice('در حال دریافت اطلاعات...');await refreshFamilies()}
function closeFamilies(){$('familiesPanel')?.classList.add('hidden');$('mainMenu')?.classList.remove('hidden');document.body.classList.remove('menu-subpage-open')}
async function refreshFamilies(){try{const r=await familyRequest('listFamilies');if(!r?.success)throw Error(r?.message||'خطا در دریافت خانواده‌ها');familyState.families=r.families||[];familyState.mine=r.myFamilies||[];renderFamilies();familyNotice('خانواده‌ها به‌روز شدند.')}catch(e){familyNotice(e.message,true)}}
function renderFamilies(){const root=$('familyList');if(!root)return;root.replaceChildren();if(!familyState.families.length){const x=document.createElement('p');x.className='family-empty';x.textContent='هنوز خانواده‌ای ساخته نشده است.';root.append(x);return}familyState.families.forEach(f=>{const card=document.createElement('article');card.className='family-card';const title=document.createElement('strong');title.textContent='♛ '+f.name+' ['+f.tag+']';const desc=document.createElement('p');desc.textContent=f.description||'خانواده‌ای با هویت مستقل';const meta=document.createElement('small');meta.textContent='اعضا: '+Number(f.memberCount||0).toLocaleString('fa-IR')+' • امتیاز: '+Number(f.score||0).toLocaleString('fa-IR');const actions=document.createElement('div');actions.className='family-card-actions';const btn=document.createElement('button');const mine=familyState.mine.some(m=>m.familyId===f.$id);btn.textContent=mine?'جزئیات خانواده':'درخواست اتحاد';btn.onclick=()=>mine?showMyFamily(f.$id):requestFamilyAlliance(f.$id);actions.append(btn);card.append(title,desc,meta,actions);root.append(card)})}
async function createFamilyFromForm(){const name=$('familyName').value.trim(),tag=$('familyTag').value.trim().toUpperCase(),description=$('familyDescription').value.trim();if(name.length<3||tag.length<2||tag.length>5){familyNotice('نام حداقل ۳ حرف و نشان ۲ تا ۵ حرف باشد.',true);return}try{familyNotice('در حال ساخت خانواده...');const r=await familyRequest('createFamily',{name,tag,description,playerName:userName||'رئیس خانواده'});if(!r?.success)throw Error(r?.message||'ساخت خانواده ناموفق بود');$('familyName').value='';$('familyTag').value='';$('familyDescription').value='';await refreshFamilies();familyNotice('خانواده ساخته شد. کد دعوت: '+r.inviteCode);showMyFamily(r.family.$id)}catch(e){familyNotice(e.message,true)}}
async function joinFamilyByCode(){const inviteCode=$('familyInviteCode').value.trim().toUpperCase();if(!inviteCode){familyNotice('کد دعوت را وارد کن.',true);return}try{const r=await familyRequest('joinFamily',{inviteCode,playerName:userName||'بازیکن'});if(!r?.success)throw Error(r?.message||'عضویت ناموفق بود');$('familyInviteCode').value='';await refreshFamilies();familyNotice('با موفقیت به خانواده پیوستی.')}catch(e){familyNotice(e.message,true)}}
async function showMyFamily(familyId){try{const r=await familyRequest('getFamilyDetails',{familyId});if(!r?.success)throw Error(r?.message||'خطا در دریافت جزئیات');const root=$('familyDetail');root.classList.remove('hidden');root.replaceChildren();const h=document.createElement('h3');h.textContent='♛ '+r.family.name+' ['+r.family.tag+']';const code=document.createElement('p');code.className='family-invite';code.textContent='کد دعوت: '+r.family.inviteCode;const copy=document.createElement('button');copy.textContent='کپی کد دعوت';copy.onclick=()=>navigator.clipboard?.writeText(r.family.inviteCode).then(()=>familyNotice('کد دعوت کپی شد.')).catch(()=>familyNotice('کد را دستی کپی کن.'));const members=document.createElement('div');members.className='family-members';const label=document.createElement('strong');label.textContent='اعضای خانواده';members.append(label);(r.members||[]).forEach(m=>{const p=document.createElement('p');p.textContent=(m.playerName||'بازیکن')+' — '+(m.role==='leader'?'رئیس':'عضو');members.append(p)});const allianceBox=document.createElement('div');allianceBox.className='family-members';const allianceTitle=document.createElement('strong');allianceTitle.textContent='اتحادهای خانوادگی';allianceBox.append(allianceTitle);const related=r.alliances||[];const incoming=related.filter(a=>a.targetFamilyId===familyId&&a.status==='pending');const outgoing=related.filter(a=>a.familyId===familyId);if(!related.length){const empty=document.createElement('p');empty.textContent='هنوز درخواستی برای اتحاد ثبت نشده است.';allianceBox.append(empty)}incoming.forEach(a=>{const line=document.createElement('div');line.className='family-card-actions';const label=document.createElement('span');label.textContent='درخواست اتحاد جدید';const yes=document.createElement('button');yes.textContent='تأیید اتحاد';yes.onclick=async()=>{try{await familyRequest('respondFamilyAlliance',{allianceId:a.$id,decision:'accepted'});familyNotice('اتحاد برقرار شد.');showMyFamily(familyId);refreshFamilies()}catch(e){familyNotice(e.message,true)}};const no=document.createElement('button');no.textContent='رد';no.onclick=async()=>{try{await familyRequest('respondFamilyAlliance',{allianceId:a.$id,decision:'rejected'});familyNotice('درخواست رد شد.');showMyFamily(familyId)}catch(e){familyNotice(e.message,true)}};line.append(label,yes,no);allianceBox.append(line)});outgoing.forEach(a=>{const p=document.createElement('p');p.textContent='درخواست اتحاد: '+(a.status==='accepted'?'تأیید شده':a.status==='rejected'?'رد شده':'در انتظار پاسخ');allianceBox.append(p)});const close=document.createElement('button');close.className='secondary';close.textContent='بستن';close.onclick=()=>root.classList.add('hidden');root.append(h,code,copy,members,allianceBox,close)}catch(e){familyNotice(e.message,true)}}
async function requestFamilyAlliance(targetFamilyId){try{const r=await familyRequest('requestFamilyAlliance',{targetFamilyId});if(!r?.success)throw Error(r?.message||'ارسال درخواست اتحاد ناموفق بود');familyNotice('درخواست اتحاد ارسال شد؛ رئیس خانواده مقصد باید آن را تأیید کند.')}catch(e){familyNotice(e.message,true)}}
