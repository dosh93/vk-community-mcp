import {appendFileSync} from 'node:fs';
globalThis.fetch = async (url,{body,method})=>{
  const m = url.split('/').pop();
  const p = Object.fromEntries(body);
  if (method!=='POST' || url !== 'https://api.vk.com/method/'+m || p.v!=='5.199') throw Error();
  if (m==='groups.getById' && p.group_ids==='123') return Response.json({response:{groups:[{id:123,name:'Тест',members_count:234}]}});
  if (p.owner_id!=='-123') throw Error();
  if (p.access_token==='bad-key') return Response.json({error:{error_code:5,error_msg:'bad-key'}});
  if (m==='wall.get') return Response.json({response:{count:2,items:[
    {date:1700000000,id:1,text:'Тест',views:{count:100},likes:{count:3},comments:{count:2},reposts:{count:1}},
    {date:1700000001,id:2,text:'Новость',likes:{count:0},comments:{count:0},reposts:{count:0}}
  ].slice(+p.offset,+p.offset + +p.count)}});
  if (m==='wall.getComments' && p.post_id==='1') return Response.json({response:{count:1,items:[{id:3,date:1700000002,text:'Комментарий'}]}});
  if (m==='wall.post' && p.from_group==='1' && p.access_token==='write-test'){
    delete p.access_token;
    appendFileSync(process.env.TEST_RECORD,JSON.stringify(p)+'\n');
    return Response.json({response:{post_id:456}});
  }
  throw Error('unexpected');
};
