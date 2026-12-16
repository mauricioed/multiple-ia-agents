'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SourceControl } = require('../src/source-control');
const { translator } = require('../media/i18n');

async function fixture(t) {
  const calls = [];
  const uri = fsPath => ({ fsPath, scheme: 'file' });
  const root = __dirname;
  const file = uri(path.join(root,'demo.txt'));
  const state = { HEAD: { name:'main', commit:'a', upstream:{remote:'origin',name:'main'} },
    remotes:[], indexChanges:[], mergeChanges:[], untrackedChanges:[],
    workingTreeChanges:[{uri:file,originalUri:file,status:5}], onDidChange:() => ({dispose(){}}) };
  const repo = { rootUri:uri(root), state, log:async()=>[], status:async()=>{},
    pull:async()=>calls.push('pull'), push:async()=>calls.push('push'),
    add:async paths=>calls.push(paths), commit:async(...args)=>calls.push(args) };
  const git = { getRepositoryRoot:async()=>repo.rootUri, repositories:[repo], toGitUri:(u,ref)=>({u,ref}) };
  const vscode = { Uri:{file:uri,from:o=>o}, workspace:{isTrusted:true},
    extensions:{getExtension:()=>({activate:async()=>({enabled:true,getAPI:()=>git})})},
    commands:{executeCommand:async(...args)=>calls.push(args)},
    window:{showOpenDialog:async()=>[uri(root)],showWarningMessage:async(_msg,_opts,label)=>label} };
  const manager = {sessions:[{id:'one',root},{id:'two',root}],activeId:'one',vault:{}};
  const panel = new SourceControl(vscode,manager,()=>{});
  t.after(()=>panel.dispose());
  let data;
  const load = async () => data = await panel.handle({op:'load',chatId:manager.activeId});
  assert.deepEqual((await load()).projects, []);
  await panel.handle({op:'open',chatId:'one'});
  await load();
  const act = (op,extra={})=>panel.handle({op,chatId:'one',token:data.token,id:0,...extra});
  return {state,repo,manager,vscode,calls,act,load,git,panel,data};
}

test('Git view ignores forged paths and rejects stale branch and chat',async t=>{
  const f=await fixture(t);
  await f.act('stage',{path:'outside'});
  assert.deepEqual(f.calls,[[path.join(__dirname,'demo.txt')]]);
  f.state.HEAD.name='other';
  await assert.rejects(f.act('stage'));
  await f.load();
  f.manager.activeId='two';
  await assert.rejects(f.act('stage'));
  assert.equal(f.calls.length,1);
});
test('only staged files can be committed and no post-commit push runs',async t=>{
  const f=await fixture(t);
  assert.equal(await f.act('commit',{message:'test'}),false);
  f.state.indexChanges.push(f.state.workingTreeChanges[0]);
  await f.load();
  assert.equal(await f.act('commit',{message:'  '}),false);
  await f.act('commit',{message:' test '});
  assert.deepEqual(f.calls,[['test',{all:false,postCommitCommand:null,useEditor:false}]]);
});
test('cancel, failure and changing chats during sync prevent a push',async t=>{
  const f=await fixture(t);
  const yes=f.vscode.window.showWarningMessage;
  f.vscode.window.showWarningMessage=async()=>undefined;
  await f.act('sync');
  assert.deepEqual(f.calls,[]);
  f.vscode.window.showWarningMessage=yes;
  f.repo.pull=async()=>{throw Error('private data');};
  await assert.rejects(f.act('sync'),e=>!e.message.includes('private data'));
  f.repo.pull=async()=>{f.manager.activeId='two';};
  await f.act('sync');
  assert.deepEqual(f.calls,[]);
});
test('active Vault, missing trust and merge conflicts prevent transfers',async t=>{
  const f=await fixture(t);
  f.manager.vault.active={root:__dirname};
  await assert.rejects(f.act('sync'));
  f.manager.vault.active=undefined;
  f.state.mergeChanges.push(f.state.workingTreeChanges[0]);
  await f.load();
  assert.equal(await f.act('push'),false);
  f.vscode.workspace.isTrusted=false;
  await assert.rejects(f.act('stage'));
  assert.ok((await f.load()).notice);
  assert.deepEqual(f.calls,[]);
});
test('diff uses the index for a partially staged file and an empty side for deletion',async t=>{
  const f=await fixture(t);
  f.state.indexChanges.push({...f.state.workingTreeChanges[0],status:0});
  await f.load();
  await f.act('diff',{id:1});
  assert.equal(f.calls[0][1].ref,'');
  f.state.workingTreeChanges[0].status=6;
  await f.load();
  await f.act('diff',{id:1});
  assert.equal(f.calls[1][2].scheme,'multiple-ia-empty');
});
test('no Git and no repository keep the chat usable in both locales',async t=>{
  const f=await fixture(t);
  f.git.getRepositoryRoot=async()=>null;
  assert.ok((await f.load()).notice);
  f.vscode.extensions.getExtension=()=>undefined;
  assert.ok((await f.load()).notice);
  assert.equal(translator('en')('Control de código fuente'),'Source Control');
  assert.equal(translator('es')('Control de código fuente'),'Control de código fuente');
});

test('external projects are explicit, unique and scoped to each chat', async t => {
  const f = await fixture(t);
  const external = f.vscode.Uri.file(path.resolve(__dirname, '..', 'src'));
  const other = { ...f.repo, rootUri:external, state:{ ...f.state, HEAD:{name:'dev',upstream:{remote:'second',name:'dev'}} } };
  f.git.repositories.push(other);
  f.git.getRepositoryRoot = async uri => uri;
  f.vscode.window.showOpenDialog = async () => [external,external,f.repo.rootUri];
  await f.act('open');
  await assert.rejects(f.act('stage'));
  const current = await f.load();
  assert.equal(current.projects.length,2);
  assert.equal(current.upstream,'second/dev');
  f.vscode.window.showOpenDialog = async () => undefined;
  assert.equal(await f.act('open'),false);
  assert.equal(await f.act('select',{project:'unlisted'}),false);
  f.manager.activeId='two';
  assert.deepEqual((await f.load()).projects,[]);
  f.manager.activeId='one';
  assert.equal((await f.load()).branch,'dev');
  const [a,b]=current.projects;
  await f.act('select',{project:b.id});
  assert.equal((await f.load()).upstream,'origin/main');
  await f.act('close',{project:b.id});
  assert.equal((await f.load()).branch,'dev');
  await f.act('close',{project:a.id});
  f.vscode.extensions.getExtension=()=>{throw Error('unexpected Git lookup');};
  assert.deepEqual((await f.load()).projects,[]);
  assert.equal(f.panel.current,undefined);
  assert.deepEqual(f.calls,[]);
});

test('a mixed selection keeps valid projects, reports skipped folders and preserves previous projects',async t=>{
  const f=await fixture(t);
  const external=f.vscode.Uri.file(path.resolve(__dirname,'..','src'));
  const invalid=f.vscode.Uri.file(path.resolve(__dirname,'..','invalid'));
  f.git.getRepositoryRoot=async uri=>uri.fsPath===invalid.fsPath ? null : uri;
  f.git.repositories.push({...f.repo,rootUri:external});
  const warnings=[];
  f.vscode.window.showWarningMessage=async text=>warnings.push(text);
  f.vscode.window.showOpenDialog=async options=>{
    assert.equal(options.canSelectMany,true);
    return [invalid,external];
  };
  await f.act('open');
  assert.equal((await f.load()).projects.length,2);
  assert.ok(warnings[0].includes(invalid.fsPath));
  f.vscode.window.showOpenDialog=async()=>[invalid];
  await assert.rejects(f.act('open'));
  assert.equal((await f.load()).projects.length,2);
});

test('row tokens bind checkout and staged actions to their own project',async t=>{
  const f=await fixture(t);
  const external=f.vscode.Uri.file(path.resolve(__dirname,'..','src'));
  const other={...f.repo,rootUri:external,state:{...f.state,HEAD:{name:'dev'}}};
  f.git.repositories.push(other);
  f.git.getRepositoryRoot=async uri=>uri;
  f.vscode.window.showOpenDialog=async()=>[external];
  await f.act('open');
  const [a,b]=(await f.load()).projects;
  assert.notEqual(a.token,b.token);
  await assert.rejects(f.act('stage',{token:a.token,project:b.id}));
  await f.act('stage',{token:b.token,project:b.id});
  assert.deepEqual(f.calls,[[path.join(__dirname,'demo.txt')]]);
  f.repo.getRefs=async()=>[{type:0,name:'main'},{type:0,name:'next'},{type:1,name:'origin/next'}];
  f.vscode.window.showQuickPick=async options=>{ assert.deepEqual(options,[{label:'next'}]);return options[0]; };
  f.repo.checkout=async branch=>f.calls.push(branch);
  await f.act('checkout',{token:b.token,project:b.id});
  assert.equal(f.calls[1],'next');
  const pinned=await f.panel.handle({op:'load',chatId:'one',pinned:b.id});
  assert.equal(pinned.graphId,b.id);
  assert.equal(pinned.id,a.id);
  await assert.rejects(f.act('stage',{token:b.token,project:b.id}));
});
