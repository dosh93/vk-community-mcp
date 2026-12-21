import {createHash} from 'node:crypto';
import {openSync,readFileSync,closeSync,fstatSync,lstatSync,constants} from 'node:fs';
import {join} from 'node:path';
import {Notice} from './notice.mjs';

export function loadPhoto(dir,file) {
  if(!/^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]{0,150}\.(png|jpe?g)$/iu.test(file))
    throw new Notice('Укажите только имя JPG или PNG из папки photos.');
  const root=join(dir,'photos'), path=join(root,file);
  let fd;
  try {
    if(!lstatSync(root).isDirectory() || !lstatSync(path).isFile()) throw Error();
    fd=openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW??0));
    const stat=fstatSync(fd);
    if(!stat.isFile() || stat.nlink!==1 || stat.size>10*1024*1024) throw Error();
    const bytes=readFileSync(fd);
    const png=/\.png$/i.test(file);
    if(png ? bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' :
      bytes.subarray(0,3).toString('hex')!=='ffd8ff') throw Error();
    return {bytes,mime:png?'image/png':'image/jpeg',sha256:createHash('sha256').update(bytes).digest('hex')};
  } catch {throw new Notice('Нужен обычный файл JPG или PNG до 10 МиБ в '+root+'. Ссылки запрещены.');}
  finally {if(fd!==undefined) closeSync(fd);}
}

export async function upload(call,request,key,group_id,photo) {
  const r=await call('photos.getWallUploadServer',{group_id},key);
  const url=new URL(r.upload_url);
  if(url.protocol!=='https:' || url.username || url.password || url.port ||
      !/(^|\.)(vk\.com|vk\.ru|userapi\.com|vkuserphoto\.ru)$/i.test(url.hostname))
    throw new Notice('Адрес загрузки не принадлежит разрешённому домену VK.');
  const body=new FormData();
  body.append('photo',new Blob([photo.bytes],{type:photo.mime}),photo.mime==='image/png'?'photo.png':'photo.jpg');
  let result;
  try {
    const response=await request(url.href,{method:'POST',redirect:'error',body,signal:AbortSignal.timeout(30000)});
    if(!response.ok) throw Error();
    result=await response.json();
    if(!result.hash || !result.server || !result.photo || result.photo==='[]') throw Error();
  } catch {throw new Notice('Сервер загрузки VK не принял фотографию.');}
  const {hash,server,photo:payload}=result;
  const [saved]=await call('photos.saveWallPhoto',{group_id,hash,server,photo:payload},key);
  if(!saved || !Number.isSafeInteger(saved.owner_id) || !Number.isSafeInteger(saved.id))
    throw new Notice('VK не вернул ID фотографии.');
  return {attachment:'photo'+saved.owner_id+'_'+saved.id,group_id,posted:false};
}
