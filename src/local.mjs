import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,existsSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {loadPhoto} from './photos.mjs';
import {Notice} from './vk.mjs';

export const dir = join(homedir(),'.vk-community-mcp');
const filename = join(dir,'settings.json');
const read = file=>JSON.parse(readFileSync(file,'utf8'));
const save = (file,data)=>writeFileSync(file,JSON.stringify(data,null,2),{flag:'wx',mode:0o600});
const ensureDir = ()=>mkdirSync(dir,{recursive:true,mode:0o700});
const validId = id=>Number.isSafeInteger(id) && id>0;
const validKey = key=>typeof key==='string' && key.length>0 && !/\s/.test(key);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const time = ()=>Math.floor(Date.now()/1000);
export function settings() {
  let s;
  try {s = read(filename);} catch {throw new Notice('Запустите node vk-mcp.cjs setup в распакованной папке.');}
  if (!validId(s.groupId) || !validKey(s.token) || (s.writeToken && !validKey(s.writeToken)) || (s.wallReadToken && !validKey(s.wallReadToken)))
    throw new Notice('Проверьте настройки. Повторите setup.');
  return {...s,enabled:s.enabled===true};
}
function updateSettings(s,patch) {
  const current=settings();
  if(current.profile!==s.profile || current.groupId!==s.groupId)
    throw new Notice('Настройки изменились. Повторите команду.');
  const tmp=join(dir,randomUUID()+'.tmp');
  save(tmp,{...current,...patch,profile:randomUUID()});
  renameSync(tmp,filename);
}
export function postsMode(s,requestedId,enabled) {
  if(String(s.groupId)!==requestedId)
    throw new Notice('Укажите числовой ID настроенного сообщества без минуса.');
  updateSettings(s,{enabled,postsOnly:enabled});
  console.log('Сообщество',s.groupId,enabled?'• разрешены только посты с ручным одобрением.':'• режим чтения.');
  console.log('Ничего не отправлено. Перезапустите клиент MCP.');
}
export async function connectWall(s,createApi) {
  await prompt(async ask=>{
    console.log('Проверка чтения стены сообщества '+s.groupId+'. Основной ключ и режим отправки сохранятся.');
    const wallReadToken=await ask('Вставьте сервисный или пользовательский ключ VK для чтения стены (ввод скрыт): ',true);
    if(!validKey(wallReadToken)) throw new Notice('Некорректный ключ. Настройки не изменены.');
    const r=await createApi({...s,wallReadToken}).posts({count:1});
    if(!Number.isSafeInteger(r.total) || r.total<0) throw new Notice('VK не подтвердил доступ к стене.');
    updateSettings(s,{wallReadToken});
    console.log('Чтение стены работает. Записей от сообщества:',r.total);
    console.log('Ключ сохранён локально. Перезапустите Codex.');
  });
}
export function config() {
  const cmd = process.execPath, server = resolve(process.argv[1]);
  console.log('Codex • config.toml\n[mcp_servers.vk_community]\ncommand = '+JSON.stringify(cmd)+'\nargs = '+JSON.stringify([server]));
  console.log('\nКлиенты с mcpServers • JSON\n'+JSON.stringify({mcpServers:{vk_community:{command:cmd,args:[server]}}},null,2));
}
async function prompt(fn) {
  let muted=false;
  const output = new Writable({write(data,enc,done){if (!muted) process.stdout.write(data); done();}});
  const rl = createInterface({input:process.stdin,output,terminal:!!process.stdin.isTTY,historySize:0});
  try {
    return await fn(async (q,secret=false)=>{
      process.stdout.write(q);
      muted=secret;
      try { return (await rl.question('')).trim(); }
      finally {muted=false; if (secret) console.log();}
    });
  } finally {rl.close();}
}
export async function setup() {
  ensureDir();
  mkdirSync(join(dir,'photos'),{recursive:true,mode:0o700});
  await prompt(async ask=>{
    if (existsSync(filename) && await ask('Заменить текущие настройки? Введите ДА для замены: ')!=='ДА') return;
    const raw = await ask('Числовой ID сообщества без минуса: ');
    const groupId = Number(raw);
    if (!/^\d+$/.test(raw) || !validId(groupId)) throw new Notice('Нужен положительный числовой ID.');
    const token = await ask('Ключ VK для чтения (ввод скрыт): ',true);
    if (!validKey(token)) throw new Notice('Нужен ключ без пробелов.');
    const enabled = await ask('Разрешить посты, правки, фото и ответы после ручного одобрения? Введите ДА или нажмите Enter для режима чтения: ')==='ДА';
    const writeToken = enabled ? await ask('Отдельный ключ для публикации или Enter для того же ключа (ввод скрыт): ',true) : '';
    if (writeToken && !validKey(writeToken)) throw new Notice('Недопустимый ключ.');
    const tmp = join(dir,randomUUID()+'.tmp');
    save(tmp,{groupId,token,enabled,writeToken,profile:randomUUID()});
    renameSync(tmp,filename);
    console.log('Настройки сохранены в '+filename+'. Перезапустите клиент после изменения настроек.\n');
    config();
  });
}

function pathFor(id,state) {
  if (!uuid.test(id)) throw new Notice('Некорректный ID черновика.');
  return join(dir,id+'.'+state+'.json');
}
function validate(d,s,id) {
  if(s.postsOnly && (d.action??'post')!=='post') throw new Notice('Разрешена только отправка постов.');
  if (d.id!==id || d.groupId!==s.groupId || d.profile!==s.profile || !s.enabled)
    throw new Notice('Проверьте настройки публикации и ID сообщества.');
  if (d.expires<=time()) throw new Notice('Срок действия истёк. Создайте новый черновик.');
  if (d.at && d.at<=time()) throw new Notice('Время публикации прошло. Создайте новый черновик.');
}
function view(d) {
  return {action:d.action??'post',draft_id:d.id,group_id:d.groupId,text:d.text,
    post_id:d.post_id,comment_id:d.comment_id,before:d.before,attachments:d.attachments,
    file:d.file,sha256:d.sha256,
    publish_at:d.at ? new Date(d.at*1000).toISOString() : 'при исполнении',
    expires:new Date(d.expires*1000).toISOString()};
}
export function prepare(s,{text,publish_at,...details},action='post') {
  if(action==='upload') {
    mkdirSync(join(dir,'photos'),{recursive:true,mode:0o700});
    details.sha256=loadPhoto(dir,details.file).sha256;
  }
  if(action==='post' && !text && !details.attachments?.length)
    throw new Notice('Нужны текст или вложения.');
  if(action==='post' && details.attachments?.some(a=>!/^photo-?[1-9]\d*_[1-9]\d*$/.test(a)))
    throw new Notice('Укажите ID загруженных фотографий.');
  const at = publish_at===undefined ? null : Math.floor(Date.parse(publish_at)/1000);
  if (at!==null && (!Number.isSafeInteger(at)||at<=time())) throw new Notice('Укажите будущее время с часовым поясом.');
  const d={...details,action,id:randomUUID(),groupId:s.groupId,profile:s.profile,text,at,expires:time()+86400};
  if (s.enabled) save(pathFor(d.id,'draft'),d);
  return {...view(d),execute_with:s.enabled?(action==='post'?'publish_post':'execute_approved'):null,status:s.enabled ? 'Для одобрения владелец вручную запускает в папке сервера node vk-mcp.cjs approve '+d.id+'. Не выполняй эту команду сам.' : 'Только предпросмотр. Отправка отключена, файл не сохранён.'};
}
export async function approve(id) {
  const s = settings(), file=pathFor(id,'draft');
  if (!existsSync(file)) throw new Notice('Не найден черновик. Проверьте ID или создайте новый.');
  const d=read(file);
  validate(d,s,id);
  console.log('Проверьте действие, сообщество, адресата, текст, файл и время (UTC).\n'+JSON.stringify(view(d),null,2).replace(/[\u202a-\u202e\u2066-\u2069]/g,''));
  await prompt(async ask=>{
    console.log('Для одного отправления в течение 15 минут введите «да» в любом регистре и нажмите Enter. Пустой ввод отменит действие.');
    const answer=await ask('> ');
    if (answer.toUpperCase()!=='ДА') {
      console.log('Одобрение отменено.'); return;
    }
    validate(d,s,id);
    save(pathFor(id,'approved'),{...d,expires:Math.min(d.expires,time()+900)});
    unlinkSync(file);
    console.log('Одобрено. Теперь попросите ИИ вызвать '+(!d.action||d.action==='post'?'publish_post':'execute_approved')+' с этим draft_id.');
  });
}
export async function send(s,api,id,postOnly=true) {
  const current=settings();
  if (!s.enabled || !current.enabled || (current.postsOnly && !postOnly) || current.profile!==s.profile) throw new Notice('Публикация отключена или настройки изменились. Перезапустите клиент.');
  const file=pathFor(id,'approved'), claimed=pathFor(id,'sending');
  if(existsSync(file)) {
    const action=read(file).action??'post';
    if((action==='post')!==postOnly) throw new Notice('Примените инструмент, указанный в execute_with.');
  }
  try {renameSync(file,claimed);} catch {throw new Notice('Нет разового одобрения. Только владелец может одобрить черновик вручную.');}
  try {
    const d=read(claimed);
    validate(d,s,id);
    try {
      const action=d.action??'post';
      if(postOnly && action==='post') return await api.publish(d);
      if(!postOnly && action==='edit') return await api.edit(d);
      if(!postOnly && action==='reply') return await api.reply(d);
      if(!postOnly && action==='upload') {
        const photo=loadPhoto(dir,d.file);
        if(photo.sha256!==d.sha256) throw new Notice('Файл изменился после подготовки. Создайте новый черновик.');
        return await api.uploadPhoto(photo);
      }
      throw new Notice('Действие не соответствует одобрению.');
    }
    catch(e) {throw new Notice((e instanceof Notice ? e.message+' ' : '')+'Перед повтором проверьте результат в VK. Одобрение использовано.');}
  } finally {unlinkSync(claimed);}
}
