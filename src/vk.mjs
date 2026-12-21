import {analytics,getWallPost,recentPost} from './analytics.mjs';
import {commentCheck} from './events.mjs';
import {upload} from './photos.mjs';
import {Notice} from './notice.mjs';
export {Notice};

function editable(post,ownerId) {
  if(post.from_id!==ownerId || post.copy_history?.length || post.donut?.is_donut || post.marked_as_ads ||
    post.post_type && post.post_type!=='post' || post.date>Date.now()/1000 || post.geo || post.signer_id)
    throw new Notice('Редактируются только обычные опубликованные записи от имени сообщества.');
  const attachments=(post.attachments??[]).map(a=>{
    const item=a[a.type];
    if(!['photo','video'].includes(a.type) || !Number.isSafeInteger(item?.owner_id) || !Number.isSafeInteger(item?.id))
      throw new Notice('У записи есть вложения, которые сервер не может безопасно сохранить. Измените её в VK.');
    return a.type+item.owner_id+'_'+item.id;
  });
  return {original:post.text??'',attachments,edited:post.edited??null};
}

const wallReads=new Set(['wall.get','wall.getById','wall.getComments']);
export function createApi(settings, request = fetch) {
  const {token,groupId,writeToken,wallReadToken}=settings;
  let queue = Promise.resolve();
  function call(method, params, key = wallReads.has(method) ? (wallReadToken || token) : token) {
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
          7:'Недостаточно прав у приложения или ключа.',15:method==='wall.get' && params.filter==='postponed' ?
            'VK не дал доступ к очереди. Проверьте раздел отложенных записей в сообществе https://vk.com/club'+groupId+'. Не отправляйте запись повторно без проверки.' :
            'Проверьте права пользователя и приложения.',
          1051:'Метод недоступен для текущего типа профиля VK.',
          27:wallReads.has(method) ?
            'VK не поддерживает чтение стены с ключом сообщества. Добавьте отдельный сервисный или пользовательский ключ через node vk-mcp.cjs wall-key.' :
            'VK отклонил авторизацию сообщества для этого метода. Проверьте тип ключа.',28:'Проверьте ключ приложения.',
          100:'Проверьте параметры запроса.',203:'Нет доступа к сообществу.',
          214:'Нет прав на публикацию.'})[code] || 'Проверьте тип ключа и права в VK.';
        throw Object.assign(new Notice(method + ' • ошибка VK ' + code + '. ' + reason),{vkCode:code});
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
    ...analytics(call,owner_id),
    commentCheck:dir=>commentCheck(dir,settings,call,request),
    async members({count,offset,sort}) {
      const r=await call('groups.getMembers',{group_id:groupId,count,offset,sort,fields:'domain'});
      return {total:r.count,offset,items:r.items.map(u=>typeof u==='number' ? {id:u} :
        {id:u.id,first_name:u.first_name,last_name:u.last_name,domain:u.domain})};
    },
    async community() {
      const r = await call('groups.getById',{group_ids:groupId,fields:'members_count'});
      const group = (r.groups ?? r)[0];
      if (group?.id !== groupId) throw new Notice('Сообщество не найдено. Проверьте ID и доступ.');
      return {id:group.id,name:group.name,screen_name:group.screen_name,members:group.members_count ?? null};
    },
    async posts({count=20,offset=0,filter='owner'}) {
      const r = await call('wall.get',{owner_id,count,offset,filter});
      return {total:r.count,offset,items:r.items.map(p=>({
        id:p.id,url:'https://vk.com/wall'+owner_id+'_'+p.id,
        date:new Date(p.date*1000).toISOString(),pinned:!!p.is_pinned,
        text:(p.text ?? '').slice(0,2000),truncated:p.text?.length > 2000,
        photos:(p.attachments??[]).flatMap(a=>{
          const x=a?.type==='photo' && a.photo;
          if(!Number.isSafeInteger(x?.owner_id)||!x.owner_id||!Number.isSafeInteger(x.id)||x.id<1) return [];
          const attachment='photo'+x.owner_id+'_'+x.id;
          return [{attachment,url:'https://vk.com/'+attachment}];
        }),
        views:p.views?.count ?? null, likes:p.likes?.count ?? null,
        comments:p.comments?.count ?? null,reposts:p.reposts?.count ?? null
      }))};
    },
    async comments({post_id,count=20,offset=0}) {
      let r;
      try {
        r=await call('wall.getComments',{owner_id,post_id,count,offset,sort:'desc'});
      } catch(e) {
        if(e.vkCode!==1051) throw e;
        const post=await recentPost(call,owner_id,post_id).catch(()=>undefined);
        const n=post?.comments?.count;
        const hint=Number.isSafeInteger(n) ? ' Счётчик на стене: '+n+'.' : '';
        throw new Notice(e.message+hint+' Тексты комментариев недоступны через API. Откройте https://vk.com/wall'+owner_id+'_'+post_id);
      }
      return {total:r.count,offset,items:r.items.map(c=>({
        id:c.id,date:new Date(c.date*1000).toISOString(),text:(c.text ?? '').slice(0,2000)
      }))};
    },
    async editSnapshot(post_id) {
      return editable(await getWallPost(call,owner_id,post_id),owner_id);
    },
    async edit({post_id,text,before}) {
      const current=editable(await getWallPost(call,owner_id,post_id),owner_id);
      if(JSON.stringify(current)!==JSON.stringify(before))
        throw new Notice('После создания черновика запись изменилась. Подготовьте правку заново.');
      const r=await call('wall.edit',{owner_id,post_id,message:text,
        ...(current.attachments.length?{attachments:current.attachments.join(',')}:{})},writeToken||token);
      if(r?.post_id!==post_id && r!==1 && r!==post_id) throw new Notice('VK не подтвердил изменение записи.');
      return {post_id,edited:true,url:'https://vk.com/wall'+owner_id+'_'+post_id};
    },
    async reply({id,text,post_id,comment_id}) {
      const r=await call('wall.createComment',{owner_id,post_id,from_group:groupId,
        reply_to_comment:comment_id,message:text,guid:id},writeToken||token);
      const cid=r?.comment_id??r;
      if(!Number.isSafeInteger(cid)||cid<=0) throw new Notice('VK не подтвердил отправку комментария.');
      return {post_id,comment_id:cid,url:'https://vk.com/wall'+owner_id+'_'+post_id+'?reply='+cid};
    },
    uploadPhoto:photo=>upload(call,request,writeToken||token,groupId,photo),
    async publish({id,text,at,attachments}) {
      const r = await call('wall.post',{owner_id,from_group:1,message:text??"",guid:id,
        ...(attachments?.length?{attachments:attachments.join(',')}:{}),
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
