export const phases=['대기','전달함','진행 중','검토 중','완료','차단'];
export function recommend(text, people) {
  const t=text.toLowerCase();
  return people.filter(p=>String(p.keywords||'').toLowerCase().split(/[\s,·]+/).some(w=>w.length>1&&t.includes(w))).map(p=>p.name);
}
export function repoPath(input){
  const v=String(input).trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'').replace(/\.git$/,'');
  if(!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(v)||/^\.{1,2}$/.test(v.split('/')[1])) throw Error('소유자/저장소 또는 GitHub 저장소 주소를 입력하세요.');
  return v;
}
export function pinned(input){
  const m=String(input).trim().match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/commit\/([a-f0-9]{40})$/i);
  if(!m)throw Error('GitHub에서 복사한 전체 커밋 주소가 필요합니다.');
  return {repo:repoPath(m[1]),sha:m[2].toLowerCase()};
}
export async function lookup(input,request=fetch){
  const repo=repoPath(input);
  const ctrl=new AbortController(), timer=setTimeout(()=>ctrl.abort(),15000);
  try{
    const res=await request('https://api.github.com/repos/'+repo+'/commits?per_page=1',{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal:ctrl.signal});
    if(!res.ok)throw Error([403,429].includes(res.status)?'GitHub 조회 제한입니다. 잠시 뒤 재시도하세요.':'저장소를 확인하세요. 비공개 저장소는 커밋 주소로 등록하세요.');
    const sha=(await res.json())?.[0]?.sha;
    if(!/^[0-9a-f]{40}$/.test(sha)) throw Error('유효한 커밋이 없습니다.');
    return {repo,sha};
  }catch(e){if(e.name==='AbortError'||e.name==='TypeError')throw Error('네트워크 또는 GitHub 연결을 확인하세요.');throw e;}
  finally{clearTimeout(timer);}
}
export function urlFor(v){
  if(!v)return '';
  try{return 'https://github.com/'+repoPath(v.repo)+'/commit/'+pinned('https://github.com/'+v.repo+'/commit/'+v.sha).sha;}catch{return '';}
}
export function linked(prompt,sets){
  return sets.find(f=>f.kind==='result'&&f.taskKey&&f.taskKey===prompt.taskKey);
}
