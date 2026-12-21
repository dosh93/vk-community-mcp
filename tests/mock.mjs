import {appendFileSync,existsSync} from 'node:fs';

const json=response=>Response.json({response});
const fail=code=>Response.json({error:{error_code:code,error_msg:'bad-key'}});
const record=data=>appendFileSync(process.env.TEST_RECORD,JSON.stringify(data)+'\n');
globalThis.fetch = async (url,{body,method,redirect})=>{
  if(method==='GET') {
    const u=new URL(url),q=u.searchParams;
    if(u.origin!=='https://lp.vk.com'||redirect!=='error'||q.get('key')!=='lp-secret'||
        q.has('access_token')||q.get('act')!=='a_check'||q.get('wait')!=='1') throw Error();
    const ts=q.get('ts');
    record({check:ts});
    if(ts==='11') {
      const comment={type:'wall_reply_new',group_id:123,object:{post_owner_id:-123,post_id:4,id:8,text:'Привет!',from_id:999}};
      return Response.json({ts:'12',updates:[comment,{...comment,group_id:456},
        {...comment,type:'message_new'},{...comment,object:{...comment.object,post_owner_id:-77}}]});
    }
    if(ts==='12') return Response.json({failed:1,ts:'22'});
    if(ts==='22') return Response.json({failed:2});
    throw Error();
  }
  if (method!=='POST' || redirect!=='error') throw Error();
  if (url==='https://pu.vk.com/mock') {
    if(!(body instanceof FormData) || body.has('access_token') || body.get('photo')?.type!=='image/png') throw Error();
    return Response.json({server:12,hash:'mock',photo:'[mock]'});
  }
  const m = url.split('/').pop();
  const p = Object.fromEntries(body);
  if (url !== 'https://api.vk.com/method/'+m || p.v!=='5.199') throw Error();
  const key=p.access_token;
  delete p.access_token;
  if(m==='groups.getLongPollSettings' && p.group_id==='123') {
    record({settings:true});
    return json({is_enabled:key!=='off',events:{wall_reply_new:1}});
  }
  if(m==='groups.getLongPollServer' && p.group_id==='123') {
    record({server:true});
    return json({key:'lp-secret',ts:'11',server:key==='unsafe'?'https://lp.vk.com.example.com/a':'https://lp.vk.com/test'});
  }
  if (key==='bad-key') return fail(5);
  const readingWall=['wall.get','wall.getComments','wall.getById'].includes(m);
  if(readingWall && key==='group-only') return fail(27);
  if(!readingWall && key==='service-test') return fail(28);
  if(m.startsWith('partnerStats.') && key==='group-only' && p.content_ids) return fail(15);
  if (key==='limited-profile') {
    if(m==='wall.getById'||m==='wall.getComments') return fail(1051);
    if(m==='wall.get' && p.filter==='postponed') return fail(15);
    if(m.startsWith('partnerStats.')) return json({items:[]});
    if(m==='wall.get' && p.owner_id==='-123' && p.filter==='owner' && p.count==='100' && p.offset==='0')
      return json({count:105,items:[{id:4,owner_id:-9,views:{count:777}},
        {id:5,owner_id:-123,is_deleted:1},{id:4,owner_id:-123,views:{count:2},comments:{count:0}},
        {id:1,owner_id:-123,comments:{count:2}}]});
    throw Error('unexpected limited-profile method');
  }
  if (m==='groups.getById' && p.group_ids==='123') return json({groups:[{id:123,name:'Тест',members_count:234}]});
  if (m==='groups.getMembers' && p.group_id==='123' && p.fields==='domain') return json({count:234,items:[{id:456,first_name:'Иван',domain:'example',contacts:'private'}]});
  if (m==='wall.getById' && p.posts==='-123_1') return json({items:[{
    owner_id:-123,id:1,from_id:-123,likes:{count:3},text:existsSync(process.env.TEST_RECORD+'.changed')?'Изменено':'Тест',
    attachments:[{type:'photo',photo:{owner_id:-123,id:7}}]
  }]});
  if (m==='photos.getWallUploadServer' && p.group_id==='123' && key==='write-test')
    return json({upload_url:'https://pu.vk.com/mock'});
  if (m==='photos.saveWallPhoto' && p.group_id==='123' && key==='write-test' && p.hash==='mock' && p.photo==='[mock]' && p.server==='12') {
    record({m});return json([{owner_id:-123,id:100,access_key:'not-for-chat'}]);
  }
  if (p.owner_id!=='-123') throw Error();
  if (m.startsWith('partnerStats.')) {
    if(key==='no-stats') return fail(15);
    const metrics={owner:{reach:{all:125},subscribe_action:8,unsubscribe_action:3,views_demographic:{age:[{value:'25-30',count:10}]}}};
    if(p.content_ids==='1' && p.content_type==='post' && m.endsWith('AllTime')) return json([{id:1,link_clicks:15}]);
    if(!p.timestamp_from || !p.timestamp_to || +p.timestamp_from>=+p.timestamp_to) throw Error();
    if(m.endsWith('getGeneralStatsTotal') && p.filters==='owner') return json({...metrics,period_from:+p.timestamp_from});
    if(m.endsWith('getGeneralStatsByPeriod') && p.interval==='day') return json({items:[{period_from:+p.timestamp_from,...metrics},{period_from:+p.timestamp_from+86400,owner:{}}]});
    if(m.endsWith('getContentStatsByPeriod') && p.content_ids==='1' && p.content_type==='post') return json([{id:1,bookmarks:2}]);
  }
  if (m==='wall.get') return json({count:2,items:[
    {date:1700000000,id:1,text:'Тест',views:{count:100},likes:{count:3},comments:{count:2},reposts:{count:1},attachments:[
      {type:'photo',photo:{owner_id:-123,id:7,access_key:'private-photo-key',sizes:[{url:'private-photo-url'}]}},
      {type:'video',video:{owner_id:-123,id:8}},
      {type:'photo',photo:{owner_id:0,id:9}},
      {type:'photo',photo:{owner_id:123,id:0}},
      {type:'photo'},
      {type:'photo',photo:{owner_id:456,id:10}}
    ]},
    {date:1700000001,id:2,text:'Новость',likes:{count:0},comments:{count:0},reposts:{count:0}}
  ].slice(+p.offset,+p.offset + +p.count)});
  if (m==='wall.getComments' && p.post_id==='1') return json({count:1,items:[{id:3,date:1700000002,text:'Комментарий'}]});
  if (key!=='write-test') throw Error();
  if (m==='wall.post' && p.from_group==='1') {record(p);return json({post_id:456});}
  if (m==='wall.edit' && p.post_id==='1' && p.attachments==='photo-123_7') {record(p);return json({post_id:1});}
  if (m==='wall.createComment' && p.from_group==='123' && p.reply_to_comment==='3' && p.post_id==='1') {
    record(p);return json({comment_id:55});
  }
  throw Error('unexpected');
};
