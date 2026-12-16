'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
const fake = {
  window: { withProgress: (_options, run) => run(undefined, token) },
  ProgressLocation: { Notification: 1 },
  Uri: { file: filename => ({ fsPath: filename }) },
  RelativePattern: class {
    constructor(base) { this.base = base; }
  },
  workspace: {
    findFiles: async pattern => ['example.js', '.env', 'secrets.js'].map(file => ({ fsPath: path.join(pattern.base.fsPath, file) }))
  }
};
let payload;
const calls = [];
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'vscode') return fake;
  if (name === './backends') return { backend(session, executable, emit, approve) {
    return {
      async run(prompt) {
        calls.push({ session, executable, prompt, approval: await approve() });
        emit({ type: 'answer', id: 'one', text: '\x60\x60\x60speckit-plan\n' + JSON.stringify(typeof payload === 'function' ? payload(prompt) : payload) + '\n\x60\x60\x60' });
      },
      dispose() {}
    };
  } };
  return load.call(this, name, ...args);
};
const { generatePlan, previewFiles, reviewHtml, workspaceChanges } = require('../src/spec-kit-plan');
Module._load = load;

test('Spec Kit plans use the chat model in a read-only turn and preserve code and an existing plan', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const feature = path.join(root, 'specs', '001-review');
  await fs.mkdir(feature, { recursive: true });
  await fs.mkdir(path.join(root, '.specify'));
  await fs.writeFile(path.join(root, '.specify', 'feature.json'), '{"feature_directory":"specs/001-review"}');
  await fs.writeFile(path.join(feature, 'spec.md'), '# Spec');
  const source = path.join(root, 'example.js');
  const original = 'before\nold code\nbetween\nother old code\nend\n';
  await fs.writeFile(source, original);
  payload = { plan: '# Implementation plan', files: [
    { path: 'example.js', action: 'modify', edits: [
      { before: 'old code\n', after: '<script>first</script>\n' },
      { before: 'other old code\n', after: 'second\n' }
    ] },
    { path: 'nested/new.js', action: 'create', content: 'new\n' }
  ] };
  // Include a context line to verify that the preview highlights only the changed line.
  payload.files[0].edits[0].before = 'before\nold code\n';
  payload.files[0].edits[0].after = 'before\n<script>first</script>\n';
  const reviews = [];
  const manager = { configuredExecutable: provider => provider + '.exe' };
  const emit = review => reviews.push(review);
  const codex = { id: 'open-chat', provider: 'codex', model: 'codex-test', root, permission: 'full', backendId: 'original' };
  await generatePlan(manager, codex, root, false, () => true, emit);
  const plan = path.join(feature, 'plan.md');
  assert.equal(await fs.readFile(plan, 'utf8'), payload.plan);
  assert.equal(await fs.readFile(source, 'utf8'), original);
  await assert.rejects(fs.stat(path.join(root, 'nested')), { code: 'ENOENT' });
  assert.equal(calls[0].session.permission, 'read');
  assert.equal(calls[0].session.backendId, undefined);
  assert.equal(codex.backendId, 'original');
  assert.equal(calls[0].approval, false);
  assert.equal(reviews[0].files[0].newText, 'before\n<script>first</script>\nbetween\nsecond\nend\n');
  assert.deepEqual(reviews[0].files[0].changes.map(item => item.newLine), [2, 4]);

  const html = reviewHtml(reviews[0], 'test-nonce');
  assert.match(html, /&lt;script&gt;first&lt;\/script&gt;/);
  assert.match(html, /data-file="0" open/);
  assert.match(html, /data-file="1">/);
  assert.match(html, /class="removed-code"[\s\S]*class="line removed" data-line="2".*old code/);
  assert.match(html, /class="added-code"[\s\S]*class="line added" data-line="2".*&lt;script&gt;/);
  assert.equal((html.match(/data-line="5".*?end/g) || []).length, 2);
  assert.ok(html.includes('grid-template-columns:minmax(0,1fr);grid-template-rows:repeat(2,minmax(0,1fr))'));
  assert.match(html, /<iframe sandbox="allow-same-origin" title="example.js">/);
  assert.doesNotMatch(html, /# Implementation plan/);
  assert.doesNotThrow(() => new vm.Script(html.match(/<script nonce="test-nonce">([\s\S]*?)<\/script>/u)[1]));

  await fs.writeFile(path.join(root, 'secrets.js'), 'private-value');
  const proposal = { ...payload, status: 'ready', plan: '# Do not replace' };
  payload = prompt => {
    const context = JSON.parse(prompt.split('Project data as JSON follows:\n')[1]);
    assert.equal(context.plan, '# Implementation plan');
    assert.deepEqual(context.paths, ['example.js', 'specs/001-review/plan.md', 'specs/001-review/spec.md']);
    if (!context.documents.length) {
      return { status: 'needs_context', files: [], read: ['example.js', 'secrets.js', '../outside.js'] };
    }
    assert.deepEqual(context.documents, [
      { path: 'example.js', text: original },
      { path: 'secrets.js', unavailable: true },
      { path: '../outside.js', unavailable: true }
    ]);
    assert.doesNotMatch(prompt, /private-value/);
    return proposal;
  };
  await generatePlan(manager, { ...codex, provider: 'claude', model: 'claude-test' }, root, true, () => true, emit, 'specs/001-review/plan.md');
  assert.equal(calls[1].executable, 'claude.exe');
  assert.equal(calls[1].session.model, 'claude-test');
  assert.match(calls[1].prompt, /existing plan/);
  assert.equal(await fs.readFile(plan, 'utf8'), '# Implementation plan');

  assert.equal(calls[2].approval, false);
  assert.equal(reviews.length, 2);
  payload = { ...proposal, files: [proposal.files[0]] };
  await assert.rejects(
    generatePlan(manager, codex, root, true, () => true, emit, 'specs/001-review/plan.md'),
    /código original/u
  );
  payload = { ...proposal, files: [{ path: 'specs/001-review/plan.md', action: 'delete', content: '# Implementation plan' }] };
  await assert.rejects(
    generatePlan(manager, codex, root, true, () => true, emit, 'specs/001-review/plan.md'),
    /código fuente/u
  );
  payload = { status: 'blocked', files: [], notes: 'Sandbox access denied' };
  await assert.rejects(
    generatePlan(manager, codex, root, true, () => true, emit, 'specs/001-review/plan.md'),
    /context.*Sandbox access denied/i
  );
  assert.equal(reviews.length, 2);

  await fs.writeFile(source, original.replace('other old code', 'changed elsewhere'));
  await assert.rejects(previewFiles(root, proposal.files), /example\.js/);
  await assert.rejects(previewFiles(root, [{ path: '../external', action: 'create', content: 'x' }]));
});

test('plan analysis reads the chat folder and can collect more than two batches without Git', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'feature'));
  await fs.writeFile(path.join(root, 'feature', 'plan.md'), 'Update app.js.');
  await fs.writeFile(path.join(root, 'app.js'), 'const oldValue = 1;\n');
  await fs.writeFile(path.join(root, 'application.properties'), 'a=' + 'x'.repeat(40 * 1024));
  await fs.writeFile(path.join(root, 'project.xml'), '<project />');
  await fs.writeFile(path.join(root, 'other.js'), 'const other = 1;\n');
  const required = ['application.properties', 'project.xml', 'other.js'];
  let rounds = 0;
  let review;
  payload = prompt => {
    rounds++;
    assert.match(prompt, /Do not write files, create worktrees, switch branches/);
    const context = JSON.parse(prompt.split('Project data as JSON follows:\n')[1]);
    assert.ok(required.every(relative => context.paths.includes(relative)));
    assert.equal(context.documents[0].text, 'const oldValue = 1;\n');
    const next = required.find(relative => !context.documents.some(file => file.path === relative && file.text));
    if (next) return { status: 'needs_context', files: [], read: [next] };
    return { status: 'ready', files: [{ path: 'app.js', action: 'modify', edits: [
      { before: 'const oldValue = 1;\n', after: 'const oldValue = 2;\n' }
    ] }] };
  };
  await generatePlan({ configuredExecutable: () => 'codex' }, { provider: 'codex', root }, root, true,
    () => true, value => { review = value; }, 'feature/plan.md');
  assert.equal(rounds, 4);
  assert.equal(review.files[0].newText, 'const oldValue = 2;\n');
  assert.equal(await fs.readFile(path.join(root, 'app.js'), 'utf8'), 'const oldValue = 1;\n');
  assert.deepEqual((await fs.readdir(root)).sort(), ['app.js', 'application.properties', 'feature', 'other.js', 'project.xml']);
});

test('workspace review compares complete saved files using the chat folder and the requested Git revision', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-git-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true });
  git('init', '-q');
  const project = path.join(root, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'Example.java'), 'class Example {\n  int x = 1;\n}\n');
  await fs.writeFile(path.join(project, 'remove.py'), 'print("old")\n');
  await fs.writeFile(path.join(root, 'outside.txt'), 'outside\n');
  git('add', '.');
  assert.equal((await workspaceChanges(project)).files.length, 2);
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'Initial');
  assert.equal((await workspaceChanges(project, true)).files.length, 2);

  const changed = 'class Example {\n  int x = 2;\n}\n';
  await fs.writeFile(path.join(project, 'Example.java'), changed);
  await fs.writeFile(path.join(project, 'new.ts'), 'export const value = 2;\n');
  await fs.unlink(path.join(project, 'remove.py'));
  await fs.writeFile(path.join(root, 'outside.txt'), 'changed outside\n');
  git('add', '--', 'project/Example.java');

  const local = await workspaceChanges(project);
  assert.deepEqual(local.files.map(file => [file.path, file.action]), [
    ['Example.java', 'modify'], ['remove.py', 'delete'], ['new.ts', 'create']
  ]);
  assert.equal(local.files[0].newText, changed);
  assert.deepEqual(local.files[0].changes, [{ oldLine: 2, newLine: 2, beforeCount: 1, afterCount: 1 }]);
  assert.match(reviewHtml({ ...local, planPath: 'plan.md', mode: 'workspace' }, 'test-nonce'), /Código actual/);
  git('add', '--', 'project');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'Implementation');
  assert.equal((await workspaceChanges(project)).files.length, 0);
  const committed = await workspaceChanges(project, true);
  assert.deepEqual(committed.files.map(file => file.path).sort(), ['Example.java', 'new.ts', 'remove.py']);
  assert.equal(committed.files[0].newText, changed);
});

test('plan review opens immediately and reports a failed generation inside the open panel', async () => {
  const pending = Promise.withResolvers();
  let receive;
  const notifications = [];
  const subscription = { dispose() {} };
  const panel = {
    onDidDispose: () => subscription,
    webview: {
      onDidReceiveMessage(listener) { receive = listener; return subscription; },
      postMessage(message) { notifications.push(message); }
    }
  };
  fake.workspace.createFileSystemWatcher = () => ({
    onDidChange: () => subscription, onDidCreate: () => subscription,
    onDidDelete: () => subscription, dispose() {}
  });
  const { showPlanReview } = require('../src/spec-kit-plan');
  showPlanReview('.', { planPath: 'plan.md' }, async () => { throw new Error('Provider failed'); }, panel, undefined, () => pending.promise);
  assert.match(panel.webview.html, /Leyendo los cambios de Git/);
  pending.resolve({ files: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(panel.webview.html, /No hay cambios de código/);
  await receive({ action: 'regenerate' });
  assert.ok(notifications.some(message => message.type === 'notice' && message.text === 'Provider failed'));
  assert.match(panel.webview.html, /Cambios locales/);
});

test('a revised proposal applies only on request to the selected code folder', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-split-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const docs = path.join(root, 'docs');
  const code = path.join(root, 'code');
  await fs.mkdir(docs);
  await fs.mkdir(path.join(code, 'src'), { recursive: true });
  await fs.writeFile(path.join(docs, 'plan.md'), 'Update src/log4j.properties in the code repository.');
  await fs.writeFile(path.join(code, 'src', 'log4j.properties'), 'level=DEBUG\n');
  let receive;
  const subscription = { dispose() {} };
  const panel = {
    onDidDispose: () => subscription,
    webview: {
      onDidReceiveMessage(listener) { receive = listener; return subscription; },
      postMessage() {}
    }
  };
  fake.workspace.createFileSystemWatcher = () => ({
    onDidChange: () => subscription, onDidCreate: () => subscription,
    onDidDelete: () => subscription, dispose() {}
  });
  const { showPlanReview } = require('../src/spec-kit-plan');
  payload = prompt => {
    const context = JSON.parse(prompt.split('Project data as JSON follows:\n')[1]);
    assert.equal(context.separateSourceFolder, true);
    assert.deepEqual(context.paths, ['src/log4j.properties']);
    assert.equal(context.documents[0].text, 'level=DEBUG\n');
    return { status: 'ready', files: [{ path: 'src/log4j.properties', action: 'modify', edits: [
      { before: 'level=DEBUG\n', after: 'level=WARN\n' }
    ] }] };
  };
  const roots = [];
  const regenerate = async sourceRoot => {
    let result;
    await generatePlan({ configuredExecutable: () => 'codex' }, { provider: 'codex', root: docs }, docs, true,
      () => true, value => { result = value; }, 'plan.md', sourceRoot);
    return result;
  };
  showPlanReview(docs, { planPath: 'plan.md' }, regenerate, panel,
    async (files, selected) => {
      assert.equal(selected, code);
      await require('../src/spec-kit-plan').applyPreview(selected, files, () => true);
    }, (_commit, root) => {
      roots.push(root);
      return { files: [] };
    }, async () => code);
  await new Promise(resolve => setImmediate(resolve));
  await receive({ action: 'source' });
  assert.deepEqual(roots, [docs, code]);
  await receive({ action: 'regenerate' });
  assert.match(panel.webview.html, /level=WARN/);
  assert.match(panel.webview.html, /<button data-edit>/);
  assert.match(panel.webview.html, /data-action="apply"/);
  const target = path.join(code, 'src', 'log4j.properties');
  await receive({ action: 'editProposal', index: 0, text: 'level=ERROR\n' });
  assert.match(panel.webview.html, /class="line added" data-line="1".*level=ERROR/);
  assert.equal(await fs.readFile(target, 'utf8'), 'level=DEBUG\n');
  await receive({ action: 'editProposal', index: 0, text: 'level=DEBUG\n' });
  assert.doesNotMatch(panel.webview.html, /data-action="apply"/);
  await receive({ action: 'apply' });
  assert.equal(await fs.readFile(target, 'utf8'), 'level=DEBUG\n');
  await receive({ action: 'editProposal', index: 0, text: 'level=ERROR\n' });
  await fs.writeFile(target, 'externally changed\n');
  await receive({ action: 'apply' });
  assert.equal(await fs.readFile(target, 'utf8'), 'externally changed\n');
  await fs.writeFile(target, 'level=DEBUG\n');
  await receive({ action: 'apply' });
  assert.equal(await fs.readFile(target, 'utf8'), 'level=ERROR\n');
  assert.equal(await fs.readFile(path.join(docs, 'plan.md'), 'utf8'), 'Update src/log4j.properties in the code repository.');
  assert.doesNotMatch(panel.webview.html, /<button data-edit>/);
});

test('open review marks a changed original and disposes its watcher', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-stale-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'example.js');
  await fs.writeFile(target, 'original\n');
  const files = await previewFiles(root, [
    { path: 'example.js', action: 'modify', edits: [{ before: 'original\n', after: 'proposed\n' }] }
  ]);
  let changed;
  let closed;
  let receive;
  let watcherDisposed = false;
  const subscription = { dispose() {} };
  const messages = [];
  const waiter = [];
  const panel = {
    onDidDispose(listener) { closed = listener; return subscription; },
    webview: {
      onDidReceiveMessage(listener) { receive = listener; return subscription; },
      postMessage(message) { messages.push(message); waiter.splice(0).forEach(resolve => resolve()); }
    }
  };
  Object.assign(fake, {
    Uri: { file: filename => ({ fsPath: filename }) },
    RelativePattern: class {},
    workspace: {
      createFileSystemWatcher() {
        return {
          onDidChange(listener) { changed = listener; return subscription; },
          onDidCreate() { return subscription; },
          onDidDelete() { return subscription; },
          dispose() { watcherDisposed = true; }
        };
      }
    }
  });
  const { showPlanReview } = require('../src/spec-kit-plan');
  showPlanReview(root, { files, planPath: 'specs/001/plan.md' }, async () => {}, panel);
  await receive({ action: 'ready' });
  assert.deepEqual(messages.at(-1), { type: 'stale', index: 0, stale: false });
  await fs.writeFile(target, 'edited locally\n');
  const notified = new Promise(resolve => waiter.push(resolve));
  changed({ fsPath: target });
  await notified;
  assert.deepEqual(messages.at(-1), { type: 'stale', index: 0, stale: true });
  closed();
  assert.equal(watcherDisposed, true);
});

test('apply writes reviewed bytes, creates nested files and deletes reviewed originals', async t => {
  const { applyPreview } = require('../src/spec-kit-plan');
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-apply-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'modify.txt'), 'original\r\n');
  await fs.writeFile(path.join(root, 'delete.txt'), 'remove\n');
  const files = await previewFiles(root, [
    { path: 'modify.txt', action: 'modify', edits: [{ before: 'original\n', after: 'proposed\n' }] },
    { path: 'nested/deep/create.txt', action: 'create', content: 'new\r\n' },
    { path: 'delete.txt', action: 'delete', content: 'remove\n' }
  ]);
  assert.match(reviewHtml({ files, planPath: 'plan.md', canApply: true }, 'test-nonce'), /data-action="apply"/);
  await applyPreview(root, files, () => true);
  assert.equal(await fs.readFile(path.join(root, 'modify.txt'), 'utf8'), files[0].newText);
  assert.equal(await fs.readFile(path.join(root, 'nested/deep/create.txt'), 'utf8'), files[1].newText);
  await assert.rejects(fs.stat(path.join(root, 'delete.txt')), { code: 'ENOENT' });
  assert.deepEqual((await fs.readdir(root)).sort(), ['modify.txt', 'nested']);
});

test('apply rejects stale or unsaved originals before creating any files', async t => {
  const { applyPreview } = require('../src/spec-kit-plan');
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-conflict-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'original.txt');
  await fs.writeFile(target, 'original\n');
  const files = await previewFiles(root, [
    { path: 'nested/new.js', action: 'create', content: 'new' },
    { path: 'original.txt', action: 'modify', edits: [{ before: 'original\n', after: 'proposed\n' }] }
  ]);
  fake.workspace ||= {};
  fake.workspace.textDocuments = [{ isDirty: true, uri: { scheme: 'file', fsPath: target } }];
  try {
    await assert.rejects(applyPreview(root, files, () => true), /original\.txt/);
    assert.equal(await fs.readFile(target, 'utf8'), 'original\n');
  } finally { delete fake.workspace.textDocuments; }
  await fs.writeFile(target, 'locally changed\n');
  await assert.rejects(applyPreview(root, files, () => true), /original\.txt/);
  assert.equal(await fs.readFile(target, 'utf8'), 'locally changed\n');
  assert.deepEqual(await fs.readdir(root), ['original.txt']);
});

test('apply restores already written originals when the review becomes inactive', async t => {
  const { applyPreview } = require('../src/spec-kit-plan');
  const { readFileSync } = require('node:fs');
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'spec-kit-rollback-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'original.txt');
  await fs.writeFile(target, 'original\r\n');
  const files = await previewFiles(root, [
    { path: 'original.txt', action: 'modify', edits: [{ before: 'original\n', after: 'proposed\n' }] },
    { path: 'nested/new.js', action: 'create', content: 'new' }
  ]);
  await assert.rejects(applyPreview(root, files, () => readFileSync(target, 'utf8') === 'original\r\n'));
  assert.equal(await fs.readFile(target, 'utf8'), 'original\r\n');
  assert.deepEqual(await fs.readdir(root), ['original.txt']);
});

test('Changes Analysis navigates separate hunks, preserves CRLF and refuses stale saves', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'changes-analysis-'));
  t.after(() => fs.rm(root, { recursive:true, force:true }));
  const git = (...args) => execFileSync('git', args, { cwd:root, windowsHide:true });
  git('init','-q');
  git('config','core.autocrlf','false');
  const target = path.join(root,'example.js');
  const before = Array.from({length:80}, (_,i) => 'line ' + i).join('\r\n');
  await fs.writeFile(target,before);
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@localhost','commit','-qm','Initial');
  const local = before.replace('line 12','first edit').replace('line 70','second edit');
  await fs.writeFile(target,local);
  const review = await workspaceChanges(root);
  assert.deepEqual(review.files[0].changes.map(h => h.newLine),[13,71]);
  let receive, close, saved=0, allowed=true;
  const messages=[];
  const sub = {dispose(){}};
  const panel={onDidDispose(fn){close=fn;return sub;},webview:{
    onDidReceiveMessage(fn){receive=fn;return sub;},postMessage(msg){messages.push(msg);}
  }};
  fake.workspace.createFileSystemWatcher=()=>({onDidChange:()=>sub,onDidCreate:()=>sub,onDidDelete:()=>sub,dispose(){}});
  require('../src/spec-kit-plan').showChangesAnalysis(root,()=>allowed,async()=>saved++,panel);
  t.after(()=>close());
  for(let n=0;n<200 && !panel.webview.html.includes('data-edit>');n++) await new Promise(resolve=>setTimeout(resolve,25));
  assert.match(panel.webview.html,/data-line="80"/);
  assert.match(panel.webview.html,/data-new="71"/);
  assert.doesNotMatch(panel.webview.html,/data-action="regenerate"/);
  const edit={action:'editProposal',index:0,text:local.replace('first edit','saved').replaceAll('\r\n','\n')};
  allowed=false;
  await receive(edit);
  assert.equal(saved,0);
  allowed=true;
  await receive(edit);
  assert.equal(saved,1);
  assert.equal(await fs.readFile(target,'utf8'),local.replace('first edit','saved'));
  await fs.writeFile(target,'other changes');
  await receive(edit);
  assert.equal(saved,1);
  assert.equal(await fs.readFile(target,'utf8'),'other changes');
  assert.ok(messages.some(msg=>msg.type==='notice' && msg.text.includes('example.js')));
  assert.equal(git('diff','--cached','--name-only').length,0);
});
