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