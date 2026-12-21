import {Notice} from './notice.mjs';

const day=86400, moscow=10800;
const date=ts=>new Date((ts+moscow)*1000).toISOString().slice(0,10);
const start=iso=>Date.parse(iso+'T00:00:00+03:00')/1000;

// The input is calendar dates, both inclusive. VK expects Unix seconds.
export function period({from,to},interval) {
  if (!!from!==!!to) throw new Notice('Укажите обе даты from и to или пропустите обе.');
  const now=Math.floor(Date.now()/1000);
  const today=start(date(now));
  const first=from ? start(from) : today-7*day;
  const last=to ? start(to) : today-day;
  if (first>last || last>today || first<0) throw new Notice('Проверьте порядок дат. Будущие даты недоступны.');
  const months={day:1,week:6,month:12}[interval] ?? 12;
  const limit=new Date((first+moscow)*1000);
  const dom=limit.getUTCDate();
  limit.setUTCMonth(limit.getUTCMonth()+months,1);
  const daysInMonth=new Date(Date.UTC(limit.getUTCFullYear(),limit.getUTCMonth()+1,0)).getUTCDate();
  limit.setUTCDate(Math.min(dom,daysInMonth));
  if(last>=limit.getTime()/1000-moscow) throw new Notice('Сократите период. Лимит сервера в месяцах — '+months+'.');
  return {timestamp_from:first,timestamp_to:Math.min(now,last+day-1)};
}
function rows(r) {
  const values=Array.isArray(r) ? r : r?.items ?? r?.stats ?? r?.data;
  if(!Array.isArray(values)) throw new Notice('VK вернул неизвестный формат статистики.');
  return values;
}
function withDelta(row) {
  const added=row?.owner?.subscribe_action, lost=row?.owner?.unsubscribe_action;
  return {...row,...(Number.isFinite(row?.period_from) ? {date_msk:date(row.period_from)} : {}),
    net_subscriptions:Number.isFinite(added)&&Number.isFinite(lost) ? added-lost : null};
}
export function analytics(call,owner_id) {
  return {
    async general(p) {
      const range=period(p);
      const r=await call('partnerStats.getGeneralStatsTotal',{owner_id,...range,filters:p.filter});
      const data=r?.owner || r?.period_from || r?.posts || r?.clips || r?.videos || r?.stories
        ? r : (Array.isArray(r) ? r[0] : r?.stats ?? r?.data ?? r?.items?.[0]);
      if (!data || !['owner','posts','clips','videos','stories'].some(k=>data[k]!=null))
        throw new Notice('VK не вернул статистику за выбранный период. Проверьте права и даты.');
      return {range,timezone:'Europe/Moscow',statistics:withDelta(data)};
    },
    async history(p) {
      const range=period(p,p.interval);
      const r=await call('partnerStats.getGeneralStatsByPeriod',{owner_id,...range,interval:p.interval,filters:p.filter});
      const items=rows(r).map(withDelta).sort((a,b)=>a.period_from-b.period_from);
      return {range,timezone:'Europe/Moscow',interval:p.interval,items};
    },
    async postStats({post_id,from,to}) {
      const range=from||to ? period({from,to}) : null;
      const method='partnerStats.getContentStats'+(range?'ByPeriod':'AllTime');
      const p={owner_id,content_type:'post',content_ids:post_id,...range};
      let issue;
      try {
        const items=rows(await call(method,p));
        const post=items.find(r=>Number(r.id)===post_id);
        if(post) return {source:method,range:range??'all_time',post};
        issue='VK не вернул расширенную статистику выбранного поста.';
      } catch(e) {
        if(!(e instanceof Notice)) throw e;
        issue=e.message;
      }
      if(range) throw new Notice(issue);
      let item,source='wall.getById';
      try {
        item=await getWallPost(call,owner_id,post_id);
      } catch (e) {
        if(e.vkCode!==1051) throw new Notice(issue+' Счётчики стены также недоступны.');
        source='wall.get';
        issue+=' VK 1051 для wall.getById. Проверена первая страница стены (до 100 записей).';
        item=await recentPost(call,owner_id,post_id);
        if(!item) throw new Notice(issue+' Запись не найдена в этой выборке. Укажите период для get_post_stats.');
      }
      return {source,warning:issue,range:'current_counters_only',
        post:{id:post_id,...Object.fromEntries(['views','likes','comments','reposts'].map(k=>[k,item[k]?.count??null]))}};
    }
  };
}
export async function getWallPost(call,owner_id,id) {
  const r=await call('wall.getById',{posts:owner_id+'_'+id});
  const p=(r.items??r)?.[0];
  if(!p || p.owner_id!==owner_id || p.id!==id || p.is_deleted)
    throw new Notice('Запись недоступна на стене выбранного сообщества.');
  return p;
}

// A bounded, read-only lookup. Never use a wall listing to authorize edits.
export async function recentPost(call,owner_id,id) {
  const page=await call('wall.get',{owner_id,filter:'owner',offset:0,count:100});
  return page.items?.find(p=>p.owner_id===owner_id && p.id===id && !p.is_deleted);
}
