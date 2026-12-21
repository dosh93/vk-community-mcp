// Minimal independent MCP test client for a clean checkout with no npm install.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';

export async function connect(options) {
  const child=spawn(options.command,options.args,{env:{...process.env,...options.env},stdio:['pipe','pipe','inherit']});
  let id=0;
  const waiting=new Map();
  function write(msg) {child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');}
  function call(method,params={}) {
    return new Promise((resolve,reject)=>{
      const key=++id;
      const timer=setTimeout(()=>{child.kill();reject(new Error('Нет ответа MCP'));},10000);
      waiting.set(key,msg=>{
        clearTimeout(timer);
        if(msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      });
      write({id:key,method,params});
    });
  }
  createInterface({input:child.stdout}).on('line',line=>{
    const msg=JSON.parse(line);
    waiting.get(msg.id)?.(msg);
    waiting.delete(msg.id);
  });
  const result=await call('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'vk-offline-test',version:'1'}});
  if(result.serverInfo.name!=='vk-community') throw Error('Ошибка инициализации MCP');
  write({method:'notifications/initialized'});
  return {listTools:()=>call('tools/list'),callTool:p=>call('tools/call',p),async close(){
    if(child.exitCode!==null) return;
    const exited=once(child,'exit');
    child.stdin.end();
    await exited;
  }};
}
