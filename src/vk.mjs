export class Notice extends Error {}

export function createApi({token, groupId, writeToken}, request = fetch) {
  let queue = Promise.resolve();
  function call(method, params, key = token) {
    // Limit requests per process. Never retry a write, even on transport errors.
    const action = queue.then(async () => {
      let result;
      try {
        const response = await request('https://api.vk.com/method/' + method, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          body: new URLSearchParams({...params, access_token:key, v:'5.199'})
        });
        if (!response.ok) throw new Notice('VK HTTP ' + response.status);
        result = await response.json();
      } catch (e) {
        if (e instanceof Notice) throw e;
        throw new Notice('Не удалось получить ответ VK. Проверьте подключение.');
      }
      // Never forward raw VK errors, which can include request parameters.
      if (result?.error) {
        const code = Number(result.error.error_code);
        const reason = ({5:'Проверьте срок действия ключа.',6:'Слишком много запросов.',
          7:'Недостаточно прав у приложения или ключа.',15:'Проверьте права пользователя и приложения.',
          27:'Проверьте ключ сообщества.',28:'Проверьте ключ приложения.',
          100:'Проверьте параметры запроса.',203:'Нет доступа к сообществу.',
          214:'Нет прав на публикацию.'})[code] || 'Проверьте тип ключа и права в VK.';
        throw new Notice(method + ' • ошибка VK ' + code + '. ' + reason);
      }
      if (result?.response == null) throw new Notice('Неожиданный ответ VK.');
      return result.response;
    });
    const pause = () => new Promise(resolve => setTimeout(resolve, 360));
    queue = action.then(pause, pause);
    return action;
  }
  const owner_id = -groupId;
  return {
    async community() {
      const r = await call('groups.getById',{group_ids:groupId,fields:'members_count'});
      const group = (r.groups ?? r)[0];
      if (group?.id !== groupId) throw new Notice('Сообщество не найдено. Проверьте ID и доступ.');
      return {id:group.id,name:group.name,screen_name:group.screen_name,members:group.members_count ?? null};
    },
    async posts({count=20,offset=0}) {
      const r = await call('wall.get',{owner_id,count,offset,filter:'owner'});
      return {total:r.count,offset,items:r.items.map(p=>({
        id:p.id,url:'https://vk.com/wall'+owner_id+'_'+p.id,
        date:new Date(p.date*1000).toISOString(),pinned:!!p.is_pinned,
        text:(p.text ?? '').slice(0,2000),truncated:p.text?.length > 2000,
        views:p.views?.count ?? null, likes:p.likes?.count ?? null,
        comments:p.comments?.count ?? null,reposts:p.reposts?.count ?? null
      }))};
    },
    async comments({post_id,count=20,offset=0}) {
      const r = await call('wall.getComments',{owner_id,post_id,count,offset,sort:'desc'});
      return {total:r.count,offset,items:r.items.map(c=>({
        id:c.id,date:new Date(c.date*1000).toISOString(),text:(c.text ?? '').slice(0,2000)
      }))};
    },
    async publish({id,text,at}) {
      const r = await call('wall.post',{owner_id,from_group:1,message:text,guid:id,
        ...(at ? {publish_date:at} : {})},writeToken || token);
      if (!Number.isSafeInteger(r?.post_id)) throw new Notice('VK не вернул ID записи.');
      return {post_id:r.post_id,scheduled:!!at,group_id:groupId,
        ...(at ? {publish_at:new Date(at*1000).toISOString()} : {url:'https://vk.com/wall'+owner_id+'_'+r.post_id})};
    }
  };
}

export function stats({items,total,offset}) {
  const metrics = {};
  for (const key of ['views','likes','comments','reposts']) {
    const values = items.map(p=>p[key]).filter(Number.isFinite);
    const sum = values.reduce((x,y)=>x+y,0);
    metrics[key] = {observations:values.length,sum:values.length ? sum : null,
      average:values.length ? +(sum/values.length).toFixed(2) : null};
  }
  const top = items.filter(p=>[p.likes,p.comments,p.reposts].every(Number.isFinite))
    .map(p=>({id:p.id,url:p.url,interactions:p.likes+p.comments+p.reposts}))
    .sort((a,b)=>b.interactions-a.interactions).slice(0,5);
  return {total_posts:total,offset,sample_size:items.length,metrics,top,
    note:'Выборка со стены, включая закреплённые записи. Пропущенные значения исключены. Просмотры могут повторяться. Топ по сумме лайков, комментариев и репостов.'};
}
