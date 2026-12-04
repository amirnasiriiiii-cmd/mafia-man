/* MAFIA MAN — dedicated full-screen navigation for menu destinations */
(function(){
 'use strict';
 const $=id=>document.getElementById(id);
 const pageIds=['menuInfo','adminPanel','storePanel','familiesPanel','mafiaProgressHub','mafiaLuckyWheel','forumPanel'];
 const baseIds=['mainMenu','entry','game'];
 function visible(el){
  if(!el)return false;
  return !el.classList.contains('hidden') && el.style.display!=='none';
 }
 function showPage(id){
  const target=$(id);
  if(!target)return;
  baseIds.forEach(key=>$(key)?.classList.add('hidden'));
  pageIds.forEach(key=>{
   const el=$(key);
   if(el&&key!==id){el.classList.add('hidden');if(key==='mafiaLuckyWheel')el.style.display='none';}
  });
  if(id==='menuInfo'){
   $('mainMenu')?.classList.remove('hidden');
  }else{
   target.classList.remove('hidden');
   if(id==='mafiaLuckyWheel')target.style.display='grid';
  }
  document.body.classList.add('menu-subpage-open');
  window.scrollTo({top:0,behavior:'instant'});
 }
 function showHome(){
  pageIds.forEach(key=>{
   const el=$(key);
   if(el){el.classList.add('hidden');if(key==='mafiaLuckyWheel')el.style.display='none';}
  });
  baseIds.forEach(key=>$(key)?.classList.toggle('hidden',key!=='mainMenu'));
  document.body.classList.remove('menu-subpage-open');
  document.body.classList.remove('mafia-entry-open');
  window.scrollTo({top:0,behavior:'instant'});
 }
 function wrapOpen(name,id,waitForCompletion){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaPageWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   if(waitForCompletion&&result&&typeof result.then==='function'){
    result.finally(()=>{if(visible($(id)))showPage(id);});
   }else if(visible($(id)))showPage(id);
   return result;
  };
  wrapped.__mafiaPageWrapped=true;
  window[name]=wrapped;
 }
 function wrapClose(name){
  const original=window[name];
  if(typeof original!=='function'||original.__mafiaCloseWrapped)return;
  const wrapped=function(){
   const result=original.apply(this,arguments);
   showHome();
   return result;
  };
  wrapped.__mafiaCloseWrapped=true;
  window[name]=wrapped;
 }
 wrapOpen('openGameSettings','menuInfo',false);
 wrapOpen('openPlayerProfile','menuInfo',true);
 wrapOpen('openAdminPanel','adminPanel',true);
 wrapOpen('openStore','storePanel',false);
 wrapOpen('openFamilies','familiesPanel',false);
 wrapOpen('openForum','forumPanel',false);
 wrapOpen('openMafiaHub','mafiaProgressHub',false);
 wrapOpen('openLuckyWheel','mafiaLuckyWheel',false);
 ['closeMenuSection','closeAdminPanel','closeStore','closeFamilies','closeForum','closeMafiaHub','closeLuckyWheel'].forEach(wrapClose);
 window.mafiaShowDedicatedPage=showPage;
 window.mafiaReturnToMainMenu=showHome;
})();