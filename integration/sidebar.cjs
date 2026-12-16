'use strict';
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const root = require('node:path').resolve(__dirname, '..');
const { chromium } = require(root + '/node_modules/playwright-core');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({viewport:{width:300,height:820}}); const errors = [];
    page.setDefaultTimeout(4000);
    page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
    await page.setContent('<html lang="es"><body><nav id="chats"></nav><details open><summary id="files-title">Archivos</summary><nav id="files"></nav></details><details class="section" id="source-control" open><summary>Control de código fuente<span class="tree-controls"></span></summary><div id="git-note"></div><div id="git-body"></div></details><details class="section" id="vault-section"><summary><button id="vault-sync"></button></summary><nav id="vault-files"></nav></details><p id="sidebar-notice"></p></body></html>');
    await page.addStyleTag({path:root+'/media/sidebar.css'});
    await page.evaluate(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage(message) {
        sent.push(message);
        const deliver = data => setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data })), 0);
        if (message.type === 'ready') deliver({type:'sidebar',activeId:'one',activeName:'Codex',activeRoot:'C:/project',sessions:[{id:'one',name:'Codex',root:'C:/project'}]});
        if (message.action === 'git') deliver({type:'sidebarReply',requestId:message.requestId,
          result:{token:'test',root:'demo',name:message.chatId,branch:'main',history:[],rows:[{group:'work',name:'file.txt',id:0,code:'M'}]}});
        if (message.action === 'list') {
          const parent = message.parent;
          const result = !parent ? [{root:true,directory:true,rootPath:'C:/project',segments:[],sessionId:'one'}] : parent.segments.length === 0 ? [{name:'src',directory:true,rootPath:'C:/project',segments:['src'],sessionId:'one'}] : [{name:'index.js',rootPath:'C:/project',segments:['src','index.js'],sessionId:'one'}];
          deliver({type:'sidebarReply',requestId:message.requestId,result});
        }
      }});
    });
    for (const file of ['i18n.js','icons.js','sidebar.js','source-control.js']) await page.addScriptTag({content:await fs.readFile(root + '/media/' + file,'utf8')});
    await page.locator('#chats .chat-select').waitFor();
    await page.locator('#files summary').filter({hasText:'src'}).click();
    await page.locator('#files .file-row').filter({hasText:'index.js'}).waitFor();
    await page.locator('.git-repo strong').filter({hasText:'one'}).waitFor({timeout:4000});
    assert.equal(await page.locator('.git-row button.git-icon').getAttribute('title'),'Preparar cambio');
    const field = page.locator('#git-body textarea');
    await field.fill('Cambio local');
    for (const id of ['two','one']) {
      await page.evaluate(activeId => window.dispatchEvent(new MessageEvent('message',{data:{type:'sidebar',activeId,activeName:'Demo',activeRoot:'C:/project',sessions:[]}})),id);
      await page.locator('.git-repo strong').filter({hasText:id}).waitFor({timeout:4000});
      assert.equal(await field.inputValue(),id==='one'?'Cambio local':'');
    }
    assert.equal(await page.locator('#git-body').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => sent.filter(item => item.type === 'ready').length),1);
    console.log('Sidebar browser regression passed: ready handshake, chat, root folder, nested folder and file rendered without JavaScript errors.');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
