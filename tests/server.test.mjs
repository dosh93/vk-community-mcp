import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
async function connect(options) {
  if(process.env.VK_TEST_PORTABLE==='1') return (await import('./portable.mjs')).connect(options);
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client=new Client({name:'vk-test',version:'1'});
  await client.connect(new StdioClientTransport(options));
  return client;
}
const file=resolve('vk-mcp.cjs'), mock=pathToFileURL(resolve('tests/mock.mjs')).href;
async function start(t,enabled=false,token='read-test') {
  const home=mkdtempSync(join(tmpdir(),'vk-test-'));
  const dir=join(home,'.vk-community-mcp'), record=join(home,'calls.txt');
  const env={HOME:home,USERPROFILE:home,TEST_RECORD:record};
  mkdirSync(dir);
  writeFileSync(join(dir,'settings.json'),JSON.stringify({groupId:123,profile:'test',enabled,token,writeToken:'write-test'}));
  const client=await connect({command:process.execPath,args:['--import',mock,file],env});
  t.after(async()=>{await client.close();rmSync(home,{recursive:true,force:true});});
  const call=(name,args={})=>client.callTool({name,arguments:args});
  const get=async(...args)=>{
    const res=await call(...args);
    assert.ok(!res.isError,res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  const approve=(id,yes)=>spawnSync(process.execPath,[file,'approve',id],{env,input:yes+'\n',encoding:'utf8'});
  return {env,dir,call,get,approve,record,tools:(await client.listTools()).tools.map(x=>x.name)};
}
test('stdio, pagination, missing metrics, comments, read-only by default',async t=>{
  const {tools,get,call,record}=await start(t);
  assert.equal(tools.length,10);
  assert.ok(!tools.includes('publish_post'));
  assert.equal((await get('get_community')).members,234);
  const wall=await get('get_posts');
  assert.deepEqual(wall.items[0].photos,[
    {attachment:'photo-123_7',url:'https://vk.com/photo-123_7'},
    {attachment:'photo456_10',url:'https://vk.com/photo456_10'}
  ]);
  assert.doesNotMatch(JSON.stringify(wall),/private-photo|access_key/);
  const second=await get('get_posts',{offset:1,count:1});
  assert.equal(second.items[0].id,2);
  assert.deepEqual(second.items[0].photos,[]);
  assert.equal((await get('get_comments',{post_id:1})).items[0].text,'Комментарий');
  const report=await get('get_statistics');
  assert.equal(report.metrics.views.average,100);
  assert.equal(report.metrics.likes.average,1.5);
  assert.equal(report.top[0].interactions,6);
  assert.ok((await call('get_posts',{owner_id:-55})).isError);
  assert.ok((await call('get_posts',{count:101})).isError);
  assert.ok((await call('prepare_post',{text:'text',publish_at:'2020-02-01T10:00:00Z'})).isError);
  assert.ok(!existsSync(record));
});
test('VK errors never expose raw tokens',async t=>{
  const {call}=await start(t,false,'bad-key');
  const result=await call('get_posts');
  assert.ok(result.isError);
  assert.ok(!JSON.stringify(result).includes('bad-key'));
  assert.match(result.content[0].text,/VK 5/);
});
test('manual approval, single use, scheduled and immediate posts',async t=>{
  const {get,call,approve,record,tools}=await start(t,true);
  assert.ok(tools.includes('publish_post'));
  const publish_at=new Date(Date.now()+3600000).toISOString();
  const {draft_id}=await get('prepare_post',{text:'Привет!',publish_at});
  assert.ok((await call('publish_post',{draft_id})).isError);
  assert.match(approve(draft_id,'нет').stdout,/отменено/);
  assert.ok((await call('publish_post',{draft_id})).isError);
  assert.ok(!existsSync(record));
  assert.match(approve(draft_id,'').stdout,/отменено/);
  assert.match(approve(draft_id,'да').stdout,/Одобрено/);
  assert.ok((await call('publish_post',{draft_id,text:'другой текст'})).isError);
  const responses=await Promise.all([call('publish_post',{draft_id}),call('publish_post',{draft_id})]);
  assert.equal(responses.filter(x=>x.isError).length,1);
  const sent=JSON.parse(readFileSync(record,'utf8'));
  assert.equal(sent.message,'Привет!');
  assert.equal(+sent.publish_date,Math.floor(Date.parse(publish_at)/1000));
  const next=await get('prepare_post',{text:'Прямо сейчас'});
  assert.equal(approve(next.draft_id,'ДА').status,0);
  assert.equal((await get('publish_post',{draft_id:next.draft_id})).url,'https://vk.com/wall-123_456');
  assert.equal(readFileSync(record,'utf8').trim().split('\n').length,2);
});
test('Участники, охват, подписки, демография, статистика поста и границы дат',async t=>{
  const {get,call}=await start(t);
  const range={from:'2025-01-01',to:'2025-01-07'};
  const members=await get('get_members');
  assert.equal(members.items[0].id,456);
  assert.ok(!members.items[0].contacts);
  const {statistics,range:r}=await get('get_statistics',{mode:'community',...range});
  assert.equal(statistics.owner.reach.all,125);
  assert.equal(statistics.owner.views_demographic.age[0].count,10);
  assert.equal(r.timestamp_from,Date.parse('2024-12-31T21:00:00Z')/1000);
  assert.equal(r.timestamp_to-r.timestamp_from,604799);
  const history=await get('get_statistics_history',range);
  assert.equal(history.items[0].net_subscriptions,5);
  assert.equal(history.items[1].net_subscriptions,null);
  assert.equal((await get('get_post_stats',{post_id:1})).post.link_clicks,15);
  assert.equal((await get('get_post_stats',{post_id:1,...range})).post.bookmarks,2);
  assert.ok((await call('get_statistics_history',{from:'2025-01-01',to:'2025-03-01'})).isError);
  assert.ok((await call('get_statistics',{from:'2025-01-01'})).isError);
});
test('Отказ VK в статистике не превращается в нулевой охват',async t=>{
  const {get,call}=await start(t,false,'no-stats');
  assert.ok((await call('get_statistics',{mode:'community'})).isError);
  const p=await get('get_post_stats',{post_id:1});
  assert.equal(p.source,'wall.getById');
  assert.equal(p.post.likes,3);
  assert.equal(p.post.reach,undefined);
  assert.match(p.warning,/15/);
});
test('Правка, защита от устаревшей версии и ответ от имени группы',async t=>{
  const {tools,get,call,record,approve}=await start(t,true);
  assert.equal(tools.length,15);
  const draft=async (tool,args)=>{
    const {draft_id}=await get(tool,args);
    assert.ok((await call('execute_approved',{draft_id})).isError);
    assert.equal(approve(draft_id,'ДА').status,0);
    assert.ok((await call('publish_post',{draft_id})).isError);
    return {draft_id};
  };
  const change={post_id:1,text:'Готово'};
  const edit=await draft('edit_post',change);
  assert.ok((await get('execute_approved',edit)).edited);
  assert.ok((await call('execute_approved',edit)).isError);
  const stale=await draft('edit_post',change);
  writeFileSync(record+'.changed','1');
  assert.match((await call('execute_approved',stale)).content[0].text,/изменилась/);
  const reply=await draft('reply_comment',{...change,comment_id:3});
  assert.equal((await get('execute_approved',reply)).comment_id,55);
  assert.equal(readFileSync(record,'utf8').trim().split('\n').length,2);
});
test('Фото, защита от подмены файла и отложенный пост с вложением',async t=>{
  const {get,call,approve,dir,record}=await start(t,true);
  mkdirSync(join(dir,'photos'));
  const name='море.png', path=join(dir,'photos',name);
  writeFileSync(path,Buffer.from('89504e470d0a1a0a000102','hex'));
  assert.ok((await call('upload_photo',{file:'../secret.png'})).isError);
  const draft=async ()=>{
    const {draft_id}=await get('upload_photo',{file:name});
    assert.equal(approve(draft_id,'ДА').status,0);
    return {draft_id};
  };
  const stale=await draft();
  writeFileSync(path,Buffer.from('89504e470d0a1a0a000103','hex'));
  assert.match((await call('execute_approved',stale)).content[0].text,/изменился/);
  assert.ok(!existsSync(record));
  const result=await get('execute_approved',await draft());
  assert.equal(result.attachment,'photo-123_100');
  assert.ok(!JSON.stringify(result).includes('not-for-chat'));
  const {draft_id}=await get('schedule_post',{attachments:[result.attachment],publish_at:new Date(Date.now()+3600000).toISOString()});
  assert.equal(approve(draft_id,'ДА').status,0);
  assert.ok((await get('publish_post',{draft_id})).scheduled);
  const sent=JSON.parse(readFileSync(record,'utf8').trim().split('\n').at(-1));
  assert.equal(sent.attachments,result.attachment);
  assert.ok(!('message' in sent) || sent.message==='');
});
test('Ключ стены проверяется отдельно. Права на посты не включают остальные действия',async t=>{
  const {env,dir,call,record}=await start(t,false,'group-only');
  const cli=(args,input='')=>spawnSync(process.execPath,['--import',mock,file,...args],{env,input,encoding:'utf8'});
  const config=()=>JSON.parse(readFileSync(join(dir,'settings.json'),'utf8'));
  const r=await call('get_posts');
  assert.match(r.content[0].text,/27.*wall-key/);
  assert.notEqual(cli(['posts-on','321']).status,0);
  assert.equal(config().enabled,false);
  assert.equal(cli(['posts-on','123']).status,0);
  const failed=cli(['wall-key'],'group-only\n');
  assert.notEqual(failed.status,0);
  assert.ok(!config().wallReadToken);
  const success=cli(['wall-key'],'service-test\n');
  assert.equal(success.status,0,success.stderr);
  assert.ok(!(success.stdout+success.stderr).includes('service-test'));
  assert.equal(config().wallReadToken,'service-test');
  assert.equal(config().token,'group-only');
  assert.equal(config().writeToken,'write-test');
  assert.ok(config().enabled && config().postsOnly);
  const client=await connect({command:process.execPath,args:['--import',mock,file],env});
  try {
    const tools=(await client.listTools()).tools.map(t=>t.name);
    assert.ok(tools.includes('publish_post'));
    for(const n of ['reply_comment','upload_photo','edit_post','execute_approved']) assert.ok(!tools.includes(n));
    const query=async(name,args={})=>{
      const r=await client.callTool({name,arguments:args});
      assert.ok(!r.isError,r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    assert.equal((await query('get_posts')).total,2);
    assert.equal((await query('get_comments',{post_id:1})).total,1);
    assert.equal((await query('get_post_stats',{post_id:1})).source,'wall.getById');
    assert.equal((await query('get_statistics',{mode:'community'})).statistics.owner.reach.all,125);
    const {draft_id}=await query('prepare_post',{text:'Только черновик'});
    const send=()=>client.callTool({name:'publish_post',arguments:{draft_id}});
    assert.ok((await send()).isError);
    assert.ok(!existsSync(record));
    assert.equal(cli(['approve',draft_id],'ДА\n').status,0);
    assert.equal((await query('publish_post',{draft_id})).post_id,456);
    assert.ok((await send()).isError);
    assert.equal(cli(['read-only','123']).status,0);
    assert.ok(!config().enabled);
    assert.equal(config().wallReadToken,'service-test');
  } finally {await client.close();}
});
test('VK 1051: счётчики только своего поста, без подмены текста, периода и прав. VK 15 не означает пустую очередь',async t=>{
  const {call,get,record}=await start(t,true,'limited-profile');
  const data=await get('get_post_stats',{post_id:4});
  assert.equal(data.source,'wall.get');
  assert.equal(data.range,'current_counters_only');
  assert.equal(data.post.views,2);
  assert.equal(data.post.comments,0);
  assert.equal(data.post.likes,null);
  assert.match(data.warning,/1051/);
  for(const post_id of [5,99]){
    const miss=await call('get_post_stats',{post_id});
    assert.ok(miss.isError);
    assert.match(miss.content[0].text,/выборке/);
  }
  assert.ok((await call('get_post_stats',{post_id:4,from:'2025-01-01',to:'2025-01-01'})).isError);
  const c=await call('get_comments',{post_id:1});
  assert.ok(c.isError);
  assert.match(c.content[0].text,/1051.*Счётчик на стене: 2.*wall-123_1/);
  const q=await call('get_posts',{filter:'postponed'});
  assert.ok(q.isError);
  assert.match(q.content[0].text,/VK 15.*очереди.*club123/);
  assert.ok((await call('edit_post',{post_id:4,text:'Тест'})).isError);
  assert.ok(!existsSync(record));
});
test('Новые комментарии только по команде. Позиция сохраняется, запрос один, события других групп исключены',async t=>{
  const {get,call,record,dir}=await start(t);
  const cursor=join(dir,'comments-123.json');
  assert.ok(!existsSync(record));
  assert.equal((await get('get_new_comments')).status,'initialized');
  const log=()=>readFileSync(record,'utf8').trim().split('\n').map(x=>JSON.parse(x));
  assert.deepEqual(log(),[{settings:true},{server:true}]);
  const result=await get('get_new_comments');
  assert.deepEqual(result.items,[{post_id:4,comment_id:8,text:'Привет!',truncated:false,url:'https://vk.com/wall-123_4?reply=8'}]);
  assert.equal(result.count,1);
  assert.deepEqual(JSON.parse(readFileSync(cursor,'utf8')),{profile:'test',ts:'12'});
  assert.equal((await get('get_new_comments')).status,'gap');
  assert.ok((await call('get_new_comments')).isError);
  assert.equal(JSON.parse(readFileSync(cursor,'utf8')).ts,'22');
  assert.deepEqual(log().filter(v=>v.check),[{check:'11'},{check:'12'},{check:'22'}]);
});
test('Выключенные события и посторонний адрес не запускают опрос',async t=>{
  const off=await start(t,false,'off');
  assert.ok((await off.call('get_new_comments')).isError);
  assert.ok(!existsSync(join(off.dir,'comments-123.json')));
  const unsafe=await start(t,false,'unsafe');
  await unsafe.get('get_new_comments');
  const result=await unsafe.call('get_new_comments');
  assert.ok(result.isError);
  assert.ok(!JSON.stringify(result).includes('lp-secret'));
  assert.ok(!readFileSync(unsafe.record,'utf8').includes('check'));
});
