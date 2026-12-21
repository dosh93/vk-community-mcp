import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {Notice} from './notice.mjs';

const validTs=ts=>/^\d{1,32}$/.test(String(ts));
const positive=id=>Number.isSafeInteger(id) && id>0;
const enabled=v=>v===true || v===1;

// Only a position, scoped to this local profile. No session key or event body on disk.
export function commentCheck(dir,settings,call,request) {
  const {groupId,profile}=settings;
  const file=join(dir,'comments-'+groupId+'.json');
  function load() {
    try {
      const cursor=JSON.parse(readFileSync(file,'utf8'));
      if(cursor.profile!==profile) return null;
      if(!validTs(cursor.ts)) throw Error();
      return String(cursor.ts);
    } catch(e) {
      if(e.code==='ENOENT') return null;
      throw new Notice('Не удалось прочитать позицию проверки комментариев.');
    }
  }
  function save(before,ts) {
    if(!validTs(ts)) throw new Notice('VK не вернул позицию событий.');
    if(load()!==before) throw new Notice('Позиция уже изменилась в другом окне. Не запускайте две проверки одновременно.');
    const tmp=join(dir,randomUUID()+'.tmp');
    writeFileSync(tmp,JSON.stringify({profile,ts:String(ts)}),{flag:'wx',mode:0o600});
    renameSync(tmp,file);
  }
  async function check() {
    const params={group_id:groupId};
    const config=await call('groups.getLongPollSettings',params);
    if(!enabled(config.is_enabled)||!enabled(config.events?.wall_reply_new))
      throw new Notice('Приём новых комментариев выключен. Для разовой проверки включите Long Poll API и событие «Новый комментарий на стене» в настройках сообщества. MCP настройки не меняет.');
    const before=load();
    const session=await call('groups.getLongPollServer',params);
    if(!validTs(session.ts)||!session.key) throw new Notice('VK не вернул параметры сеанса.');
    if(before===null){
      save(null,session.ts);
      return {status:'initialized',note:'Начальная позиция сохранена. Следующая ручная проверка покажет доступные новые комментарии. История не загружалась.'};
    }
    let data;
    try {
      const url=new URL(session.server);
      if(url.protocol!=='https:' || url.username || url.password || url.port ||
        !/(^|\.)vk\.(com|ru)$/i.test(url.hostname)) throw Error();
      url.search=new URLSearchParams({act:'a_check',key:session.key,ts:before,wait:'1'});
      const r=await request(url.href,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!r.ok) throw Error();
      data=await r.json();
    } catch {
      throw new Notice('Нет ответа сервера событий VK. Позиция сохранена без изменений.');
    }
    if(data?.failed===1 || data?.failed===3) {
      save(before,data.failed===1?data.ts:session.ts);
      return {status:'gap',warning:'VK утратил часть истории. Сохранена новая позиция. Проверьте пропущенные комментарии на стене.'};
    }
    if(!Array.isArray(data?.updates)||data.failed)
      throw new Notice('Не удалось проверить события VK. Позиция не изменена. Повторите проверку позже.');
    const items=[];
    for(const ev of data.updates) {
      if(ev?.type!=='wall_reply_new' || ev.group_id!==groupId) continue;
      const c=ev.object;
      if(c?.post_owner_id!==-groupId || !positive(c.id) || !positive(c.post_id)) continue;
      const text=typeof c.text==='string'?c.text:'';
      items.push({post_id:c.post_id,comment_id:c.id,text:text.slice(0,2000),truncated:text.length>2000,
        url:'https://vk.com/wall-'+groupId+'_'+c.post_id+'?reply='+c.id});
    }
    save(before,data.ts);
    return {status:'checked',count:items.length,items:items.slice(-50),
      ...(items.length>50?{warning:'Показаны только последние 50 комментариев этой порции. Позиция обновлена.'}:{})};
  }
  let busy=false;
  return async ()=>{
    if(busy) throw new Notice('Проверка комментариев уже выполняется.');
    busy=true;
    try {return await check();} finally {busy=false;}
  };
}
