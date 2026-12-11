'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const workspace = { isTrusted: true, textDocuments: [] };
const load = Module._load;
Module._load = function (name, ...args) {
  return name === 'vscode' ? { workspace } : load.call(this, name, ...args);
};
const { boardHtml, listSpecs, saveStatus } = require('../src/spec-kit-board');
const { Sidebar } = require('../src/sidebar');
Module._load = load;

test('Spec Kit menu follows the active folder and offers setup plus Kanban', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'spec-kit-menu-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = await fs.realpath(temp);
  const session = { id: 'chat', root };
  const sidebar = new Sidebar({ fileTree: { activeSession: () => session } });
  assert.equal(await sidebar.initializeSpecKit('old-chat', root), undefined);
  const menu = await sidebar.initializeSpecKit(session.id, root);
  assert.deepEqual(menu.items.map(item => item.action), ['kanban', 'setup']);
  await fs.mkdir(path.join(root, '.specify'));
  const existing = await sidebar.initializeSpecKit(session.id, root);
  assert.notEqual(existing.items[1].label, menu.items[1].label);
});

test('Kanban persists a move while preserving the original spec and rejects stale edits', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'spec-kit-board-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = await fs.realpath(temp);
  const folder = path.join(root, 'specs', '001-first-feature');
  const spec = path.join(folder, 'spec.md');
  const original = '\uFEFF# Example\r\n\r\n## Description\r\n\r\nKeep this text.\r\n';
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(spec, original);
  await fs.writeFile(path.join(folder, 'tasks.md'), '- [x] First\r\n- [ ] Second\r\n');
  const [card] = await listSpecs(root);
  assert.equal(card.status, 'En curso');
  const html = boardHtml(root, [card], 'test');
  assert.match(html, /draggable="true"/u);
  assert.match(html, /<option value="En curso" selected>/u);
  const script = html.match(/<script[^>]*>([\s\S]+)<\/script>/u)[1];
  assert.doesNotThrow(() => new vm.Script(script));
  await saveStatus(root, card, 'Completada');
  const edited = original.replace('# Example\r\n', '# Example\r\n\r\n**Status**: Completada\r\n');
  assert.equal(await fs.readFile(spec, 'utf8'), edited);
  const [moved] = await listSpecs(root);
  assert.equal(moved.status, 'Completada');
  await assert.rejects(saveStatus(root, card, 'Borrador'), /actualiza/u);
  await assert.rejects(saveStatus(root, moved, 'invalid'), /válido/u);
  await saveStatus(root, moved, 'Borrador');
  assert.equal(await fs.readFile(spec, 'utf8'), edited.replace('Completada', 'Borrador'));
});
