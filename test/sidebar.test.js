'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const fake = { workspace:{getConfiguration:()=>({get:()=> 'theme'})}, extensions:{all:[]}, Uri:{file:fsPath=>({fsPath})} };
const load = Module._load;
Module._load = function(name,...args) { return name === 'vscode' ? fake : load.call(this,name,...args); };
const { Sidebar } = require('../src/sidebar');
const { FileIcons } = require('../src/file-icons');
Module._load = load;
test('compact sidebar follows the active chat and contains only chats and files without usage rows', async () => {
  const messages = []; const opened = [];
  const manager = { sessions:[{id:'one',name:'Custom title',root:'.'}],activeId:'one',running:new Map(),
    fileTree:{getChildren:async()=>[{name:'doc.md',uri:{},segments:['doc.md']}],open:async(entry,preview)=>opened.push([entry,preview])},
    selectSession:async id=>{manager.activeId=id;} };
  const view = new Sidebar(manager); view.view={webview:{postMessage:message=>messages.push(message)}};
  await view.publish(); assert.equal(messages[0].activeName,'Custom title');
  await view.handle({action:'list',requestId:1}); assert.equal(messages.at(-1).result[0].uri,undefined);
  await view.handle({action:'open',requestId:2,entry:{name:'doc.md'},preview:true}); assert.deepEqual(opened,[[{name:'doc.md'},true]]);
  await view.refreshFiles(); assert.equal(messages.at(-1).revision,1);
});
test('compact explorer reuses file theme icons for concurrent requests and rejects paths outside the extension', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'sidebar-icons-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'theme.json'),JSON.stringify({fileExtensions:{md:'md'},folder:'folder',iconDefinitions:{md:{iconPath:'markdown.svg'},folder:{iconPath:'../outside.svg'}}}));
  fake.extensions.all=[{extensionUri:{fsPath:root},packageJSON:{contributes:{iconThemes:[{id:'theme',path:'theme.json'}]}}}];
  const icons = new FileIcons(); const webview={asWebviewUri:uri=>uri.fsPath};
  const results=await Promise.all([icons.icon(webview,{name:'a.md'}),icons.icon(webview,{name:'b.md'})]);
  assert.deepEqual(results,[path.join(root,'markdown.svg'),path.join(root,'markdown.svg')]);
  assert.equal(await icons.icon(webview,{name:'folder',directory:true}),undefined);
});

test('explorer search returns content matches only for the active chat and folder', async () => {
  const entry = { name: 'guide.md', segments: ['notes', 'guide.md'], markdown: true, pathMatch: false };
  const session = { id: 'chat', root: 'workspace' };
  const messages = [];
  const searches = [];
  const opened = [];
  const sidebar = new Sidebar({ fileTree: {
    activeSession: () => session,
    search: async (active, root, query) => {
      searches.push([active, root, query]);
      return { results: [entry], partial: false };
    },
    open: async (...args) => opened.push(args)
  } });
  sidebar.view = { webview: { postMessage: message => messages.push(message) } };
  const request = { action: 'searchFiles', requestId: 1, sessionId: session.id, rootPath: session.root, query: 'literal text' };
  await sidebar.handle(request);
  assert.deepEqual(messages.at(-1).result, { results: [entry], partial: false });
  await sidebar.handle({ ...request, rootPath: 'elsewhere' });
  await sidebar.handle({ ...request, sessionId: 'another-chat' });
  assert.deepEqual(messages.slice(1).map(message => message.result.results), [[], []]);
  assert.deepEqual(searches, [[session, session.root, 'literal text']]);
  await sidebar.handle({ action: 'open', entry, preview: true });
  assert.deepEqual(opened, [[entry, true]]);
});

test('explorer search opens ancestor folders and preserves other tree entries', async () => {
  const vm = require('node:vm');
  const script = await fs.readFile(path.join(__dirname, '../media/sidebar.js'), 'utf8');
  function node(children = []) {
    return {
      children, isConnected: true, open: false, value: '',
      classList: new Set(),
      querySelector() { return this.container; },
      append() {}, before() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}
    };
  }
  const match = node();
  match.classList.remove = match.classList.delete.bind(match.classList);
  const sibling = node();
  const notes = node();
  notes.container = node([match, sibling]);
  const other = node();
  const root = node();
  root.container = node([notes, other]);
  const files = node([root]);
  const element = id => id === 'files' ? files : node();
  const context = vm.createContext({
    ChatI18n: { translator: () => text => text },
    document: { documentElement: { lang: 'en' }, getElementById: element, createElement: () => node(), addEventListener() {} },
    window: { addEventListener() {} }, acquireVsCodeApi: () => ({ postMessage() {} }),
    chatIcon: () => node(), setInterval() {}, clearTimeout() {}
  });
  vm.runInContext(script, context);
  const { paths, loaders, reveal, update } = vm.runInContext(
    '({ paths: treePaths, loaders: folderLoaders, reveal: revealSearchMatches, update: updateFileSearch })', context);
  for (const [entry, relative] of [[root, ''], [notes, 'notes'], [other, 'other'], [match, 'notes/guide.md'], [sibling, 'notes/other.md']]) {
    paths.set(entry, relative);
  }
  const visited = [];
  for (const entry of [root, notes, other]) loaders.set(entry, async () => { visited.push(entry); });
  await reveal([{ segments: ['notes', 'guide.md'] }], () => true);
  assert.deepEqual(visited, [root, notes]);
  assert.ok(root.open && notes.open);
  assert.equal(other.open, false);
  assert.equal(files.hidden, undefined);
  assert.deepEqual(notes.container.children, [match, sibling]);
  assert.ok(match.classList.has('search-match'));
  assert.equal(sibling.classList.has('search-match'), false);
  update();
  assert.equal(match.classList.has('search-match'), false);
  assert.equal(notes.open, true);
});

test('a new explorer search collapses folders opened only by the previous search', async () => {
  const vm = require('node:vm');
  const script = await fs.readFile(path.join(__dirname, '../media/sidebar.js'), 'utf8');
  function node(children = []) {
    return {
      children, isConnected: true, open: false, value: '',
      classList: new Set(),
      querySelector() { return this.container; },
      append() {}, before() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}
    };
  }
  const guide = node(); const deep = node(); const readme = node(); const manual = node();
  const nested = node(); nested.container = node([deep]);
  const notes = node(); notes.container = node([guide, nested]);
  const docs = node(); docs.container = node([readme]);
  const user = node(); user.container = node([manual]); user.open = true;
  const root = node(); root.open = true; root.container = node([notes, docs, user]);
  const files = node([root]);
  const context = vm.createContext({
    ChatI18n: { translator: () => text => text },
    document: { documentElement: { lang: 'en' }, getElementById: id => id === 'files' ? files : node(), createElement: () => node(), addEventListener() {} },
    window: { addEventListener() {} }, acquireVsCodeApi: () => ({ postMessage() {} }),
    chatIcon: () => node(), setInterval() {}, clearTimeout() {}
  });
  vm.runInContext(script, context);
  const { paths, loaders, reveal } = vm.runInContext('({ paths: treePaths, loaders: folderLoaders, reveal: revealSearchMatches })', context);
  for (const [entry, relative] of [[root, ''], [notes, 'notes'], [nested, 'notes/nested'], [docs, 'docs'], [user, 'user'],
    [guide, 'notes/guide.md'], [deep, 'notes/nested/deep.md'], [readme, 'docs/readme.md'], [manual, 'user/manual.md']]) paths.set(entry, relative);
  for (const entry of [root, notes, nested, docs, user]) loaders.set(entry, async () => {});
  await reveal([{ segments: ['notes', 'nested', 'deep.md'] }, { segments: ['user', 'manual.md'] }], () => true);
  assert.ok(notes.open && nested.open && user.open);
  await reveal([{ segments: ['notes', 'guide.md'] }, { segments: ['docs', 'readme.md'] }], () => true);
  assert.equal(nested.open, false);
  assert.ok(root.open && notes.open && docs.open);
  assert.equal(user.open, true);
  await reveal([], () => true);
  assert.equal(notes.open, false);
  assert.equal(docs.open, false);
  assert.ok(root.open && user.open);
});

test('vault creation uses the selected directory and refreshes only the affected tree', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sidebar-vault-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.after(() => { delete fake.window; });
  const messages = [];
  const observedFolders = [];
  const sidebar = new Sidebar({
    sessions: [],
    vault: {
      active: { root, name: 'Vault' },
      localRoot: async () => root,
      rememberFolder: async (_, segments) => observedFolders.push(segments)
    }
  });
  sidebar.view = { webview: { postMessage: message => messages.push(message) } };
  let name = 'notes';
  let choice = 1;
  fake.window = {
    showQuickPick: async choices => choices[choice],
    showInputBox: async () => name
  };
  const request = { action: 'vaultCreate', vaultRoot: root, requestId: 1 };
  await sidebar.handle(request);
  assert.ok((await fs.stat(path.join(root, 'notes'))).isDirectory());
  choice = 0;
  name = 'entry';
  const folder = { rootPath: root, directory: true, segments: ['notes'] };
  await sidebar.handle({ ...request, selection: folder });
  const entry = path.join(root, 'notes', 'entry.md');
  await fs.writeFile(entry, 'existing content');
  await sidebar.handle({ ...request, selection: folder });
  assert.ok(messages.at(-1).error);
  assert.equal(await fs.readFile(entry, 'utf8'), 'existing content');
  name = 'next.markdown';
  await sidebar.handle({ ...request, selection: { ...folder, directory: false, segments: ['notes', 'entry.md'] } });
  assert.equal(await fs.readFile(path.join(root, 'notes', name), 'utf8'), '');
  name = '../outside';
  await sidebar.handle({ ...request, selection: folder });
  assert.ok(messages.at(-1).error);
  name = undefined;
  await sidebar.handle(request);
  assert.deepEqual(observedFolders, [[], ['notes'], ['notes']]);
  await sidebar.handle({ action: 'refreshFiles' });
  await sidebar.handle({ action: 'refreshVault' });
  assert.deepEqual(messages.filter(message => message.type === 'sidebar')
    .map(message => [message.revision, message.vaultRevision]), [[0, 1], [0, 2], [0, 3], [1, 3], [1, 4]]);
});
