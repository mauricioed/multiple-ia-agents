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
git('init','-q','-b','other',path.join(base,'external'));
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
    await frame.locator('.git-project-bar button').click({timeout:5000});
    await frame.locator('.git-repo').filter({hasText:'external'}).waitFor({timeout:6000});
    await frame.locator('.git-project').filter({hasText:'demo'}).locator('.git-path').click({timeout:4000});
    await frame.locator('.git-repo').filter({hasText:'demo'}).waitFor({timeout:6000});
    await frame.locator('.git-project:has([aria-pressed=true])').filter({hasText:'demo'}).waitFor({timeout:6000});
    const picker=frame.locator('.git-picker');
    await picker.selectOption({label:'external'});
    await frame.locator('.git-graph .empty').waitFor({timeout:6000});
    await picker.selectOption({value:''});
    await frame.locator('.git-commit').first().waitFor({timeout:6000});
    await frame.locator('.git-panel').filter({hasText:'external'}).evaluate(node=>{node.open=false;});
    const gitBody = frame.locator('#git-body');
    const height = await gitBody.evaluate(node=>node.clientHeight);
    const demo = frame.locator('.git-panel').filter({hasText:'demo'}).locator('summary.git-repo');
    const graph = frame.locator('.git-graph > summary');
    await demo.click({position:{x:6,y:12},timeout:4000});
    await graph.click({position:{x:6,y:12},timeout:4000});
    await frame.locator('.git-graph:not([open])').waitFor({timeout:4000});
    const compact = await gitBody.evaluate(node=>({
      height:node.clientHeight,
      gap:node.getBoundingClientRect().bottom-node.querySelector('.git-graph > summary').getBoundingClientRect().bottom
    }));
    if(compact.gap>2 || compact.height>=height) throw Error('Unused Source Control space: '+JSON.stringify(compact));
    console.log('Expanded and collapsed heights, bottom gap:',height,compact.height,compact.gap);
    // The test profile has no Vault account. Measure the existing header without connecting one.
    const vault=frame.locator('#vault-section');
    const hidden=await vault.evaluate(node=>{const prev=node.hidden;node.hidden=false;return prev;});
    const gap=await vault.evaluate(node=>node.getBoundingClientRect().top-document.querySelector('.git-graph > summary').getBoundingClientRect().bottom);
    if(gap>2 || gap<0) throw Error('Unexpected gap before Vault: '+gap);
    console.log('Distance to Vault header:',gap);
    await page.locator('.part.sidebar').screenshot({path:path.join(base,'compact.png')});
    await vault.evaluate((node,value)=>{node.hidden=value;},hidden);
    await graph.click({position:{x:6,y:12},timeout:4000});
    await demo.click({position:{x:6,y:12},timeout:4000});
    if(await gitBody.evaluate(node=>node.clientHeight)<=compact.height) throw Error('Source Control did not expand');
    console.log(await frame.locator('#source-control').innerText());
    await page.locator('.part.sidebar').screenshot({path:path.join(base,'sidebar.png')});
    console.log(base);
    const field=frame.locator('.git-panel').filter({hasText:'demo'}).locator('textarea');
    await frame.locator('.git-panel').filter({hasText:'demo'}).locator('.git-input button').click({timeout:4000});
    if (!(await field.inputValue()).includes('draft.md')) throw Error('Missing staged file');
    await field.fill('Temporary draft');
    const pending=frame.locator('.git-row').filter({hasText:'notes.md'});
    await pending.locator('.git-icon').click({timeout:4000});
    await frame.locator('.git-panel .git-group').filter({hasText:'draft.md'}).filter({hasText:'notes.md'}).waitFor({timeout:6000});
    if(await field.inputValue()!=='Temporary draft') throw Error('Draft lost');
    await pending.locator('.git-icon').click({timeout:4000});
    await frame.locator('.git-panel .git-group').filter({hasText:'draft.md'}).filter({hasText:'notes.md'}).waitFor({state:'detached',timeout:6000});
    await frame.locator('.git-panel').filter({hasText:'demo'}).locator('.git-primary').click({timeout:4000});
    await frame.locator('.git-commit').filter({hasText:'Temporary draft'}).waitFor({timeout:8000});
    if(await field.inputValue() || git('show','--format=','--name-only','HEAD').toString().trim()!=='draft.md') throw Error('Wrong commit');
    await frame.locator('.git-analysis').click({timeout:5000});
    let review;
    for (let i=0;i<60 && !review;i++) {
      for (const candidate of page.frames()) {
        if (await candidate.locator('.file [data-edit]').count().catch(()=>0)) review=candidate;
      }
      if (!review) await new Promise(resolve=>setTimeout(resolve,150));
    }
    if (!review) throw Error('Changes Analysis missing: '+await frame.locator('#git-note').innerText());
    const comparison = review.frameLocator('.file[open] iframe');
    await comparison.locator('.added-code').waitFor({timeout:5000});
    if (!(await comparison.locator('.removed-code').innerText()).includes('revised') ||
        !(await comparison.locator('.added-code').innerText()).includes('pending')) throw Error('Wrong analysis versions');
    await page.screenshot({path:path.join(base,'analysis.png')});
    await review.locator('[data-edit]').click({timeout:5000});
    await comparison.locator('textarea').fill('reviewed locally',{timeout:5000});
    await review.locator('[data-save]').click({timeout:5000});
    async function updatedReview(selector,text) {
      for (let i=0;i<80;i++) {
        for (const candidate of page.frames()) {
          if (await candidate.locator(selector).filter({hasText:text}).count().catch(()=>0)) return candidate;
        }
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('Analysis did not refresh: '+text);
    }
    await updatedReview('.added-code','reviewed locally');
    review=await updatedReview('.file summary','notes.md');
    if(fs.readFileSync(path.join(root,'notes.md'),'utf8')!=='reviewed locally' ||
      git('show','HEAD:notes.md').toString()!=='revised' || git('diff','--cached','--name-only').length) throw Error('Wrong save target');
    await review.locator('[data-action=commit]').click({timeout:5000});
    review=await updatedReview('.file summary','draft.md');
    if(await review.locator('[data-edit]').count()) throw Error('Historical commit is editable');
    console.log('Changes Analysis compared, edited and saved without modifying HEAD or index.');
    await pending.locator('.git-path').click({timeout:4000});
    await page.locator('.monaco-diff-editor').first().waitFor({timeout:7000});
    const projects = frame.locator('.git-project');
    if (await projects.count() !== 2) throw Error('Expected two repositories');
    await projects.filter({hasText:'external'}).locator('.git-path').click({timeout:4000});
    await frame.locator('.git-repo').filter({hasText:'external'}).waitFor({timeout:6000});
    await projects.filter({hasText:'external'}).locator('.git-more').click({timeout:4000});
    await frame.locator('.git-popup button').last().click({timeout:4000});
    await projects.filter({hasText:'external'}).waitFor({state:'detached',timeout:5000});
    await frame.locator('.git-repo').filter({hasText:'demo'}).waitFor({timeout:6000});
    await projects.locator('.git-close').click({timeout:4000});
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
