'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { chromium } = require('playwright-core');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-git-test-'));
const root = path.join(base,'demo');
const profile = path.join(base,'profile');
const language = process.argv[2] || 'en';
fs.mkdirSync(root);
const git = (...args) => execFileSync('git',args,{cwd:root,windowsHide:true});
git('init','-q','-b','main');
git('config','user.name','Local Test');
git('config','user.email','test' + '@' + 'example.invalid');
git('config','commit.gpgsign','false');
function add(name,subject) {
  fs.writeFileSync(path.join(root,name),subject);
  git('add',name); git('commit','-qm',subject);
}
add('notes.md','Initial notes');
git('checkout','-qb','feature');
add('index.js','Add navigation');
git('checkout','-q','main');
add('readme.md','Document setup');
git('merge','--no-ff','feature','-qm','Merge navigation');
git('init','-q','--bare',path.join(base,'origin.git'));
git('remote','add','origin',path.join(base,'origin.git'));
git('push','-qu','origin','main');
fs.writeFileSync(path.join(root,'notes.md'),'revised');
fs.writeFileSync(path.join(root,'draft.md'),'draft');
const env = { ...process.env, CHAT_GIT_TEST_ROOT:root };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(process.env.VSCODE_EXECUTABLE || path.join(process.env.LOCALAPPDATA,'Programs/Microsoft VS Code/Code.exe'),
  ['--user-data-dir='+profile,'--extensions-dir='+path.join(base,'extensions'),'--disable-workspace-trust','--disable-updates',
    '--skip-welcome','--skip-release-notes','--disable-telemetry','--lang='+language,'--remote-debugging-port=0',
    '--extensionDevelopmentPath='+path.resolve(__dirname,'..'),'--extensionTestsPath='+__filename.replace('-run.cjs','.cjs'),root],
  {env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let output = '';
for (const stream of [child.stdout,child.stderr]) stream.on('data',data=>{output=(output+data).slice(-3500);});
(async()=>{
  let browser;
  try {
    for(let i=0;i<180&&!fs.existsSync(path.join(base,'ready'))&&child.exitCode===null;i++) await new Promise(resolve=>setTimeout(resolve,200));
    if (!fs.existsSync(path.join(base,'ready'))) throw Error(output);
    const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split(/\s/)[0];
    browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
    const page=browser.contexts()[0].pages()[0];
    let frame;
    for(let i=0;i<25&&!frame;i++) {
      for(const f of page.frames()) if(await f.locator('.git-repo').count()) frame=f;
      if(!frame) await new Promise(resolve=>setTimeout(resolve,200));
    }
    if(!frame) {
      console.log(await Promise.all(page.frames().map(async f=>[f.url().slice(0,40),await f.locator('body').innerText({timeout:800}).then(x=>x.slice(0,350)).catch(()=>'-')])));
      console.log(output.slice(-800));
    }
    if(!frame) throw Error('Missing Git panel: '+await page.locator('.part.sidebar').innerText());
    console.log(await frame.locator('#source-control').innerText());
    await page.locator('.part.sidebar').screenshot({path:path.join(base,'sidebar.png')});
    console.log(base);
    const field=frame.locator('#git-body textarea');
    await field.fill('Temporary draft');
    const pending=frame.locator('.git-row').filter({hasText:'notes.md'});
    await pending.locator('.git-icon').click({timeout:4000});
    await frame.locator('.git-group').filter({hasText:'draft.md'}).filter({hasText:'notes.md'}).waitFor({timeout:6000});
    if(await field.inputValue()!=='Temporary draft') throw Error('Draft lost');
    await pending.locator('.git-icon').click({timeout:4000});
    await frame.locator('.git-group').filter({hasText:'draft.md'}).filter({hasText:'notes.md'}).waitFor({state:'detached',timeout:6000});
    await frame.locator('.git-primary').click({timeout:4000});
    await frame.locator('.git-commit').filter({hasText:'Temporary draft'}).waitFor({timeout:8000});
    if(await field.inputValue() || git('show','--format=','--name-only','HEAD').toString().trim()!=='draft.md') throw Error('Wrong commit');
    await pending.locator('.git-path').click({timeout:4000});
    await page.locator('.monaco-diff-editor').first().waitFor({timeout:7000});
    await frame.locator('.git-project .git-icon').click({timeout:4000});
    await frame.locator('.git-repo').waitFor({state:'detached',timeout:5000});
    await frame.locator('#git-body .git-primary').waitFor({timeout:4000});
    if (await frame.locator('.git-repo').count()) throw Error('Project still open');
    console.log('UI stage, unstage, draft, commit and diff verified.');
  } finally {
    fs.writeFileSync(path.join(base,'done'),'');
    await browser?.close();
    if(child.exitCode===null) child.kill();
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
