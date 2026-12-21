import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

console.log('Проверка MCP на вымышленных данных. Ключи и подключение к VK не нужны.');
const run=spawnSync(process.execPath,['--test','tests/server.test.mjs'],{
  cwd:fileURLToPath(new URL('.',import.meta.url)),env:{...process.env,VK_TEST_PORTABLE:'1'},stdio:'inherit'
});
if(run.status===0) console.log('Готово. Локальные проверки пройдены. Права на реальном сообществе не проверялись.');
process.exitCode=run.status??1;
