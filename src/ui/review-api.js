import { remoteRoot } from './remote-path.js';

// Owner actions never retry in the background. A lost response can follow
// a successful write, in which case the owner must refresh before retrying.
export async function reviewRequest(body,signal) {
  const response=await fetch(remoteRoot()+'orbit/review',{
    method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer',signal,
    headers:{'content-type':'application/json','x-orbit-review':'1'},body:JSON.stringify(body),
  });
  const result=await response.json().catch(()=>null);
  if (!response.ok || !result) {
    const code=response.status===401 || response.status===403 ? 'forbidden' : result?.error;
    throw Object.assign(Error('Review request failed'),{code:code??'unavailable'});
  }
  return result;
}
