import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const file=resolve('vk-mcp.cjs'), mock=pathToFileURL(resolve('tests/mock.mjs')).href;
async function start(t,enabled=false,token='read-test') {
  const home=mkdtempSync(join(tmpdir(),'vk-test-'));
  const dir=join(home,'.vk-community-mcp'), record=join(home,'calls.txt');
  const env={HOME:home,USERPROFILE:home,TEST_RECORD:record};
  mkdirSync(dir);
  writeFileSync(join(dir,'settings.json'),JSON.stringify({groupId:123,profile:'test',enabled,token,writeToken:'write-test'}));
  const client=new Client({name:'vk-test',version:'1'});
  t.after(async()=>{await client.close();rmSync(home,{recursive:true,force:true});});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['--import',mock,file],env}));
  const call=(name,args={})=>client.callTool({name,arguments:args});
  const get=async(...args)=>{
    const res=await call(...args);
    assert.ok(!res.isError,res.content[0].text);
    return JSON.parse(res.content[0].text);
  };
  const approve=(id,yes)=>spawnSync(process.execPath,[file,'approve',id],{env,input:yes+'\n',encoding:'utf8'});
  return {call,get,approve,record,tools:(await client.listTools()).tools.map(x=>x.name)};
}
test('stdio, pagination, missing metrics, comments, read-only by default',async t=>{
  const {tools,get,call,record}=await start(t);
  assert.equal(tools.length,5);
  assert.ok(!tools.includes('publish_post'));
  assert.equal((await get('get_community')).members,234);
  assert.equal((await get('get_posts',{offset:1,count:1})).items[0].id,2);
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
  assert.match(approve(draft_id,'ДА').stdout,/Одобрено/);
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
