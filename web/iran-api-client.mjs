'use strict';

/**
 * Browser-side transport for the Iran-hosted API.
 * The bearer token must come from the Iran auth service; Appwrite JWTs are not accepted.
 */
export function createIranApiClient({baseUrl='',getAccessToken,fetchImpl=globalThis.fetch}={}){
  if(typeof getAccessToken!=='function') throw new TypeError('getAccessToken is required');
  if(typeof fetchImpl!=='function') throw new TypeError('fetch implementation is required');
  const root=String(baseUrl||'').replace(/\/+$/,'');
  async function call(namespace,action,payload={}){
    if(!['game','social'].includes(namespace)) throw new Error('Invalid API namespace');
    const token=await getAccessToken();
    if(typeof token!=='string'||!token.trim()) throw new Error('برای ادامه ابتدا وارد حساب شو.');
    const data={...(payload||{}),action};
    delete data.userId;
    const response=await fetchImpl(root+'/api/'+namespace,{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'Authorization':'Bearer '+token,
        'Accept':'application/json'
      },
      cache:'no-store',
      credentials:'same-origin',
      body:JSON.stringify(data)
    });
    let result;
    try{result=await response.json();}catch{throw new Error('پاسخ سرور ایران قابل خواندن نیست.');}
    if(!response.ok||result?.success===false){
      const error=new Error(result?.message||'درخواست به سرور ایران ناموفق بود.');
      error.status=response.status;
      error.details=result;
      throw error;
    }
    return result;
  }
  return Object.freeze({
    game:(action,payload={})=>call('game',action,payload),
    social:(action,payload={})=>call('social',action,payload)
  });
}
