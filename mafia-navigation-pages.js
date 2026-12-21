/* MAFIA MAN — central full-screen navigation controller */
(function(){
 'use strict';
 const $=id=>document.getElementById(id);
 const pageIds=['menuInfo','adminPanel','storePanel','familiesPanel','mafiaProgressHub','mafiaLuckyWheel','forumPanel'];
 const baseIds=['mainMenu','entry','game'];
 const isShown=el=>!!el&&!el.classList.contains('hidden')&&!el.hidden&&el.style.display!=='none';
 function hide(el){
  if(!el)return;
  el.classList.add('hidden');
  el.hidden=true;
  if(el.id==='mafiaLuckyWheel')el.style.display='none';
 }
 function openPage(id){
  const page=$(id);
  if(!page)return false;
  pageIds.forEach(other=>{if(other!==id)hide($(other))});
  baseIds.forEach(key=>hide($(key)));
  page.hidden=false;
  page.removeAttribute('hidden');
  page.classList.remove('hidden');
  page.style.removeProperty('display');
  if(id==='mafiaLuckyWheel')page.style.display='grid';
  document.body.classList.add('menu-subpage-open');
  document.body.classList.remove('mafia-entry-open');
  document.body.dataset.mafiaPage=id;
  try{window.scrollTo({top:0,behavior:'auto'})}catch(_){}
  return true;
 }
 function returnToMenu(){
  pageIds.forEach(id=>hide($(id)));
  $('entry')?.classList.add('hidden');
  $('game')?.classList.add('hidden');
  const menu=$('mainMenu');
  if(menu){menu.hidden=false;menu.removeAttribute('hidden');menu.classList.remove('hidden');menu.style.removeProperty('display')}
  document.body.classList.remove('menu-subpage-open','mafia-entry-open');
  delete document.body.dataset.mafiaPage;
  try{window.scrollTo({top:0,behavior:'auto'})}catch(_){}
 }
 function wrapOpen(name,id){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaNavWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   const reveal=()=>{if(isShown($(id)))openPage(id)};
   if(result&&typeof result.then==='function')result.then(reveal).catch(reveal);
   else reveal();
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaNavWrapped',{value:true});
  window[name]=wrapped;
 }
 function wrapClose(name){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaNavCloseWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   returnToMenu();
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaNavCloseWrapped',{value:true});
  window[name]=wrapped;
 }
 // The game-entry chooser is also its own screen, separate from the homepage
 // and from every feature page.
 const originalOpenEntry=window.openGameEntry;
 if(typeof originalOpenEntry==='function'&&!originalOpenEntry.__mafiaNavWrapped){
  const openEntry=function(){
   pageIds.forEach(id=>hide($(id)));
   const result=originalOpenEntry.apply(this,arguments);
   const entry=$('entry');
   if(entry){entry.hidden=false;entry.removeAttribute('hidden');entry.classList.remove('hidden');}
   $('mainMenu')?.classList.add('hidden');
   $('game')?.classList.add('hidden');
   document.body.classList.remove('menu-subpage-open');
   document.body.classList.add('mafia-entry-open');
   document.body.dataset.mafiaPage='entry';
   try{window.scrollTo({top:0,behavior:'auto'})}catch(_){}
   return result;
  };
  Object.defineProperty(openEntry,'__mafiaNavWrapped',{value:true});
  window.openGameEntry=openEntry;
 }
 const originalBack=window.backToMainMenu;
 if(typeof originalBack==='function'&&!originalBack.__mafiaNavCloseWrapped){
  const back=function(){const result=originalBack.apply(this,arguments);returnToMenu();return result};
  Object.defineProperty(back,'__mafiaNavCloseWrapped',{value:true});
  window.backToMainMenu=back;
 }
 wrapOpen('openGameSettings','menuInfo');
 wrapOpen('openPlayerProfile','menuInfo');
 wrapOpen('openAdminPanel','adminPanel');
 wrapOpen('openStore','storePanel');
 wrapOpen('openFamilies','familiesPanel');
 wrapOpen('openForum','forumPanel');
 wrapOpen('openMafiaHub','mafiaProgressHub');
 wrapOpen('openLuckyWheel','mafiaLuckyWheel');
 ['closeMenuSection','closeAdminPanel','closeStore','closeFamilies','closeForum','closeMafiaHub','closeLuckyWheel'].forEach(wrapClose);

 // Lobby destinations are separate full-screen pages. Game controls themselves
 // remain actions (ready, vote, create/join) and are not hijacked by navigation.
 const workspace=()=> $('lobbyWorkspace');
 const directChildren=()=>Array.from(workspace()?.children||[]);
 let lobbyRestore=[];
 function ensureLobbyActionNav(){
  const root=workspace(); if(!root)return null;
  let nav=$('lobbyActionNav');
  if(!nav){
   nav=document.createElement('nav');nav.id='lobbyActionNav';nav.className='mm-lobby-action-nav';
   nav.setAttribute('aria-label','صفحه‌های لابی');
   const entries=[
    ['builder','♛','ساخت اتاق بازی','تنظیمات و ساخت اتاق اختصاصی'],
    ['join','⌑','ورود با کد اتاق','ورود به اتاق خصوصی یا دعوتی'],
    ['public','♟','اتاق‌های عمومی','مشاهده و انتخاب اتاق‌های قابل ورود']
   ];
   entries.forEach(([key,icon,title,desc])=>{
    const b=document.createElement('button');b.type='button';b.className='mm-lobby-destination';
    b.innerHTML='<span class="mm-lobby-destination-icon">'+icon+'</span><span><b>'+title+'</b><small>'+desc+'</small></span><i>←</i>';
    b.addEventListener('click',()=>{
     if(key==='builder'){window.toggleRoomCreationSettings?.(true);return}
     openLobbyDestination(key==='join'?'joinRoomPage':'publicRoomsPage',title);
     if(key==='public')window.loadPublicRooms?.();
    });
    nav.append(b);
   });
   const top=root.querySelector(':scope > .workspace-top');
   if(top)top.insertAdjacentElement('afterend',nav);else root.prepend(nav);
  }
  return nav;
 }
 function restoreLobbyWorkspace(){
  const root=workspace();if(!root)return;
  const lessonPage=$('trainingLessonPage');if(lessonPage){lessonPage.classList.add('hidden');lessonPage.hidden=true;}
  lobbyRestore.forEach(([el,wasHidden])=>{if(!el)return;el.classList.toggle('hidden',wasHidden);el.hidden=wasHidden;});
  lobbyRestore=[];
  $('lobbySubpageBack')?.remove();
  const nav=$('lobbyActionNav');if(nav)nav.classList.remove('hidden');
  const top=root.querySelector(':scope > .workspace-top');
  const chooserBack=top?.querySelector('button');
  if(chooserBack)chooserBack.textContent='← انتخاب لابی دیگر';
 }
 function openLobbyDestination(targetId,title,priorSnapshot){
  const root=workspace(),target=$(targetId);if(!root||!target)return false;
  restoreLobbyWorkspace();
  lobbyRestore=priorSnapshot||directChildren().map(el=>[el,el.classList.contains('hidden')||el.hidden]);
  directChildren().forEach(el=>{
   if(el.classList.contains('workspace-top')||el===target)return;
   el.classList.add('hidden');el.hidden=true;
  });
  target.classList.remove('hidden');target.hidden=false;
  const nav=$('lobbyActionNav');if(nav)nav.classList.add('hidden');
  const top=root.querySelector(':scope > .workspace-top');
  const back=top?.querySelector('button');
  if(back){back.textContent='← بازگشت به لابی';back.onclick=restoreLobbyWorkspace;}
  if(! $('lobbySubpageBack')){
   const b=document.createElement('button');b.id='lobbySubpageBack';b.type='button';
   b.className='mm-lobby-page-back';b.textContent='← بازگشت به لابی';
   b.addEventListener('click',restoreLobbyWorkspace);
   target.insertAdjacentElement('afterbegin',b);
  }
  const heading=target.querySelector('h3');
  if(heading&&title)heading.setAttribute('aria-label',title);
  try{target.scrollIntoView({block:'start',behavior:'auto'})}catch(_){}
  return true;
 }
 const originalSelectLobby=window.selectLobbyMode;
 if(typeof originalSelectLobby==='function'&&!originalSelectLobby.__mafiaDestinationWrapped){
  const wrapped=async function(mode){
   restoreLobbyWorkspace();
   const result=await originalSelectLobby.apply(this,arguments);
   const root=workspace();
   if(root){
    ['joinRoomPage','publicRoomsPage','roomCreationSettings'].forEach(id=>{const el=$(id);if(el){el.classList.add('hidden');el.hidden=true;}});
    if(mode!=='training')ensureLobbyActionNav()?.classList.remove('hidden');
    else $('lobbyActionNav')?.classList.add('hidden');
   }
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaDestinationWrapped',{value:true});
  window.selectLobbyMode=wrapped;
 }
 const originalToggleBuilder=window.toggleRoomCreationSettings;
 if(typeof originalToggleBuilder==='function'&&!originalToggleBuilder.__mafiaDestinationWrapped){
  const wrapped=function(open){
   if(open){
    restoreLobbyWorkspace();
    const prior=directChildren().map(el=>[el,el.classList.contains('hidden')||el.hidden]);
    const result=originalToggleBuilder.apply(this,arguments);
    openLobbyDestination('roomCreationSettings','ساخت اتاق بازی',prior);
    return result;
   }
   const result=originalToggleBuilder.apply(this,arguments);
   restoreLobbyWorkspace();
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaDestinationWrapped',{value:true});
  window.toggleRoomCreationSettings=wrapped;
 }
 const originalBackLobby=window.backToLobbyChooser;
 if(typeof originalBackLobby==='function'&&!originalBackLobby.__mafiaDestinationWrapped){
  const wrapped=function(){restoreLobbyWorkspace();return originalBackLobby.apply(this,arguments)};
  Object.defineProperty(wrapped,'__mafiaDestinationWrapped',{value:true});
  window.backToLobbyChooser=wrapped;
 }

 // Academy lessons open as their own reading screen with a dedicated return.
 const originalTrainingLesson=window.toggleTrainingLesson;
 if(typeof originalTrainingLesson==='function'&&!originalTrainingLesson.__mafiaDestinationWrapped){
  const wrapped=function(lesson){
   const root=workspace();if(!root)return originalTrainingLesson.apply(this,arguments);
   const prior=directChildren().map(el=>[el,el.classList.contains('hidden')||el.hidden]);
   const result=originalTrainingLesson.apply(this,arguments);
   const source=$('trainingLessonContent');
   if(!source)return result;
   let page=$('trainingLessonPage');
   if(!page){page=document.createElement('section');page.id='trainingLessonPage';page.className='panel luxury-panel';page.style.cssText='width:100%;max-width:900px;margin:12px auto 24px';root.append(page)}
   const lessonTitle=source.querySelector('strong')?.textContent||'درس آکادمی';
   page.replaceChildren();
   const back=document.createElement('button');back.type='button';back.className='mm-lobby-page-back';back.textContent='← بازگشت به آکادمی';back.onclick=restoreLobbyWorkspace;
   const title=document.createElement('h2');title.textContent=lessonTitle;
   const body=document.createElement('div');body.className='academy-lesson-content';body.innerHTML=source.querySelector('p')?.outerHTML||'';
   page.append(back,title,body);
   lobbyRestore=prior;
   directChildren().forEach(el=>{if(el!==page){el.classList.add('hidden');el.hidden=true}else{el.classList.remove('hidden');el.hidden=false}});
   $('lobbyActionNav')?.classList.add('hidden');
   const top=root.querySelector(':scope > .workspace-top'),topBack=top?.querySelector('button');
   if(topBack){topBack.textContent='← بازگشت به آکادمی';topBack.onclick=restoreLobbyWorkspace}
   page.scrollIntoView({block:'start',behavior:'auto'});
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaDestinationWrapped',{value:true});
  window.toggleTrainingLesson=wrapped;
 }

 window.mafiaOpenLobbySubpage=openLobbyDestination;
 window.mafiaBackToLobby=restoreLobbyWorkspace;

 window.mafiaShowDedicatedPage=openPage;
 window.mafiaReturnToMainMenu=returnToMenu;
 // Small pickers are pages too: never expand them underneath the form.
 function openPickerPage(id,title){
  const panel=$(id);if(!panel)return;
  panel.classList.add('mm-fullscreen-picker');
  panel.hidden=false;panel.removeAttribute('hidden');
  panel.querySelector('.mm-picker-page-header')?.remove();
  const header=document.createElement('div');header.className='mm-picker-page-header';
  const back=document.createElement('button');back.type='button';back.className='mm-lobby-page-back';back.textContent='← بازگشت';
  back.addEventListener('click',()=>closePickerPage(id));
  const heading=document.createElement('h2');heading.textContent=title;
  header.append(back,heading);panel.prepend(header);
  document.body.classList.add('mm-picker-page-open');
  document.body.dataset.mafiaPicker=id;
  try{panel.scrollTop=0;window.scrollTo({top:0,behavior:'auto'})}catch(_){}
 }
 function closePickerPage(id){
  const panel=$(id);if(!panel)return;
  panel.classList.remove('mm-fullscreen-picker');
  panel.hidden=true;panel.setAttribute('hidden','');
  panel.querySelector('.mm-picker-page-header')?.remove();
  document.body.classList.remove('mm-picker-page-open');
  delete document.body.dataset.mafiaPicker;
 }
 function wrapPickerToggle(name,id,title){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaPickerWrapped)return;
  const wrapped=function(){
   const panel=$(id),wasOpen=!!panel&&!panel.hidden;
   const result=original.apply(this,arguments);
   if(panel){
    if(wasOpen)closePickerPage(id);
    else if(!panel.hidden)openPickerPage(id,title);
   }
   return result;
  };
  Object.defineProperty(wrapped,'__mafiaPickerWrapped',{value:true});
  window[name]=wrapped;
 }
 wrapPickerToggle('toggleGuestAvatarPicker','guestPresetAvatarPanel','انتخاب آواتار مهمان');
 wrapPickerToggle('togglePresetAvatarPicker','presetAvatarPanel','انتخاب آواتار پروفایل');
 const originalGuestSelect=window.selectGuestAvatar;
 if(typeof originalGuestSelect==='function'&&!originalGuestSelect.__mafiaPickerWrapped){
  const wrapped=function(){const result=originalGuestSelect.apply(this,arguments);closePickerPage('guestPresetAvatarPanel');return result};
  Object.defineProperty(wrapped,'__mafiaPickerWrapped',{value:true});window.selectGuestAvatar=wrapped;
 }
 const originalPresetSave=window.savePresetAvatar;
 if(typeof originalPresetSave==='function'&&!originalPresetSave.__mafiaPickerWrapped){
  const wrapped=function(){const result=originalPresetSave.apply(this,arguments);const closeIfSaved=()=>{if($('presetAvatarPanel')?.hidden)closePickerPage('presetAvatarPanel')};if(result&&typeof result.then==='function')result.then(closeIfSaved);else closeIfSaved();return result};
  Object.defineProperty(wrapped,'__mafiaPickerWrapped',{value:true});window.savePresetAvatar=wrapped;
 }
})();

/* Load the mobile luxury skin without touching gameplay or backend logic. */
(function(){
 const id='mafia-mobile-luxury-v1';
 if(document.getElementById(id))return;
 const link=document.createElement('link');link.id=id;link.rel='stylesheet';
 link.href='./mafia-mobile-luxury-v1.css?v=20261221-1';
 document.head.appendChild(link);
})();
