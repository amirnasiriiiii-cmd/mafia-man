/* MAFIA MAN — unified, isolated full-screen page navigation */
(function(){
 'use strict';
 const $=id=>document.getElementById(id);
 const pageIds=['menuInfo','adminPanel','storePanel','familiesPanel','mafiaProgressHub','mafiaLuckyWheel','forumPanel'];
 const baseIds=['mainMenu','entry','game'];
 const pageClasses=['menu-modal','admin-panel','panel','families-panel','mafia-hub','lucky-wheel-overlay','forum-panel'];
 function visible(el){return !!el&&!el.classList.contains('hidden')&&el.style.display!=='none'&&!el.hidden}
 function hidePage(el){
  if(!el)return;
  el.classList.add('hidden');
  el.hidden=true;
  if(el.id==='mafiaLuckyWheel')el.style.display='none';
 }
 function showPage(id){
  const target=$(id); if(!target)return;
  pageIds.forEach(key=>{const el=$(key);if(el&&el!==target)hidePage(el)});
  baseIds.forEach(key=>{const el=$(key);if(el)el.classList.add('hidden')});
  target.hidden=false;
  target.removeAttribute('hidden');
  target.classList.remove('hidden');
  target.style.removeProperty('display');
  if(id==='mafiaLuckyWheel')target.style.display='grid';
  if(id==='menuInfo'){
   const main=$('mainMenu'); if(main)main.classList.remove('hidden');
  }
  document.body.classList.add('menu-subpage-open');
  document.body.classList.remove('mafia-entry-open');
  window.scrollTo({top:0,behavior:'instant'});
 }
 function showHome(){
  pageIds.forEach(key=>hidePage($(key)));
  baseIds.forEach(key=>{
   const el=$(key); if(el)el.classList.toggle('hidden',key!=='mainMenu');
  });
  document.body.classList.remove('menu-subpage-open','mafia-entry-open');
  window.scrollTo({top:0,behavior:'instant'});
 }
 function wrapOpen(name,id){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaPageWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   if(result&&typeof result.then==='function'){
    result.then(()=>{if(visible($(id)))showPage(id)}).catch(()=>{if(visible($(id)))showPage(id)});
   }else if(visible($(id)))showPage(id);
   return result;
  };
  wrapped.__mafiaPageWrapped=true; window[name]=wrapped;
 }
 function wrapClose(name){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaCloseWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   showHome(); return result;
  };
  wrapped.__mafiaCloseWrapped=true;window[name]=wrapped;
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
 window.mafiaShowDedicatedPage=showPage;
 window.mafiaReturnToMainMenu=showHome;
})();