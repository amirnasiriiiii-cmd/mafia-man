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
 window.mafiaShowDedicatedPage=openPage;
 window.mafiaReturnToMainMenu=returnToMenu;
})();