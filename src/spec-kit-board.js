'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { listDirectory, readMarkdown } = require('./core');
const { t, language } = require('./i18n');

const states = [
  ['Borrador', ['draft', 'pending', 'pendiente']],
  ['Planificada', ['planned', 'planificado', 'ready']],
  ['En curso', ['in progress', 'en progreso', 'in-progress']],
  ['Completada', ['complete', 'completed', 'done', 'completado']]
];

function plain(text) {
  return text.replace(/!?\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/[*_\x60]+/gu, '').replace(/\s+/gu, ' ').trim();
}

function metadata(lines, labels) {
  const pattern = new RegExp('^\\s*(?:\\*\\*)?(?:' + labels + ')(?:\\*\\*)?\\s*:\\s*(.+)$', 'iu');
  for (const line of lines) {
    if (/^\s*#{2,}\s/u.test(line)) break;
    const match = pattern.exec(line);
    if (match) return plain(match[1]);
  }
  return '';
}

function paragraph(lines) {
  const start = lines.findIndex(line => /^\s*[\p{L}\d]/u.test(line) && !/^\s*\d+\.\s/u.test(line));
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && (!line.trim() || /^\s*#/u.test(line)));
  return plain(lines.slice(start, end < 0 ? undefined : end).join(' '));
}

function describeSpec(text) {
  const lines = text.replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/u);
  const titleIndex = lines.findIndex(line => /^#\s+/u.test(line));
  const body = lines.slice(titleIndex + 1);
  const heading = body.findIndex(line => /^#{2,6}\s+(?:descripci[oó]n|description|resumen|summary|overview|objetivo|objective|propósito|purpose)(?:\s|:|$)/iu.test(line));
  const story = body.findIndex(line => /^#{2,6}\s+(?:user story|historia de usuario)\s+\d/iu.test(line));
  const nextSection = index => {
    const next = body.findIndex((line, offset) => offset > index && /^\s*#/u.test(line));
    return body.slice(index + 1, next < 0 ? undefined : next);
  };
  const stories = body.findIndex(line => /^#{2,6}\s+(?:historias de usuario|user stories)(?:\s|$)/iu.test(line));
  const firstStory = stories < 0 ? '' : nextSection(stories)
    .find(line => /^\s*(?:[-*+] |\d+\. )/u.test(line))?.replace(/^\s*(?:[-*+] |\d+\. )/u, '');
  const input = metadata(body, 'input|entrada').replace(/^(?:user description|descripci[oó]n del usuario):\s*/iu, '').replace(/^"(.*)"$/u, '$1');
  return {
    description: (metadata(body, 'descripci[oó]n|description|resumen|summary') ||
      (heading >= 0 && paragraph(nextSection(heading))) || (input !== '$ARGUMENTS' && input) ||
      paragraph(nextSection(-1)) || (story >= 0 && paragraph(nextSection(story))) || plain(firstStory || '')).slice(0, 1000),
    status: metadata(lines, 'estado|status')
  };
}

function getState(explicit, tasks, hasPlan) {
  if (explicit) {
    const key = explicit.toLowerCase();
    return states.find(([name, aliases]) => [name.toLowerCase(), ...aliases].includes(key))?.[0] || explicit;
  }
  const checks = [...tasks.matchAll(/^\s*(?:[-*+]|\d+\.)\s+\[([ x])\]\s+/gimu)];
  const done = checks.filter(check => check[1].toLowerCase() === 'x').length;
  if (done && done === checks.length) return 'Completada';
  if (done) return 'En curso';
  return hasPlan || checks.length ? 'Planificada' : 'Borrador';
}

function setStatus(text, status) {
  const clean = text.replace(/<!--[\s\S]*?-->/gu, comment => comment.replace(/[^\r\n]/gu, ' '));
  const section = /^\s*#{2,}[ \t]/mu.exec(clean);
  const header = clean.slice(0, section?.index ?? clean.length);
  const field = /^[ \t]*(?:\*\*)?(?:estado|status)(?:\*\*)?[ \t]*:[ \t]*(?:\*\*)?[ \t]*(\S(?:.*?\S)?)[ \t]*$/imu;
  const match = new RegExp(field.source, field.flags + 'd').exec(header);
  if (match) {
    const [start, end] = match.indices[1];
    return text.slice(0, start) + status + text.slice(end);
  }
  const heading = /^\uFEFF?#\s+[^\r\n]+/mu.exec(header);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const fieldText = '**Status**: ' + status;
  if (!heading) {
    const start = text.startsWith('\uFEFF') ? 1 : 0;
    return text.slice(0, start) + fieldText + newline + newline + text.slice(start);
  }
  const end = heading.index + heading[0].length;
  const rest = text.slice(end);
  const separator = rest.startsWith(newline + newline) ? '' : newline;
  return text.slice(0, end) + newline + newline + fieldText + separator + rest;
}

const saving = new Set();
async function saveStatus(root, card, status) {
  if (!states.some(([name]) => name === status)) throw new Error(t('Estado de especificación no válido.'));
  const expected = path.join(root, ...card.parts);
  if (saving.has(expected)) throw new Error(t('Actualiza el tablero antes de volver a guardar.'));
  saving.add(expected);
  let staging;
  const isDirty = () => vscode.workspace.textDocuments?.some(document =>
    document.isDirty && document.uri.scheme === 'file' && !path.relative(expected, document.uri.fsPath));
  try {
    const original = await readMarkdown(root, card.parts);
    if (path.relative(expected, original.target) || original.hash !== card.hash || isDirty()) {
      throw new Error(t('La especificación ha cambiado. Guarda el archivo y actualiza el tablero.'));
    }
    const content = setStatus(original.text, status);
    if (content === original.text) return;
    const mode = (await fs.stat(original.target)).mode & 0o777;
    staging = await fs.mkdtemp(path.join(path.dirname(expected), '.kanban-'));
    const temporary = path.join(staging, 'spec.md');
    await fs.writeFile(temporary, content, { mode });
    const current = await readMarkdown(root, card.parts);
    if (!vscode.workspace.isTrusted || path.relative(expected, current.target) || current.hash !== original.hash || isDirty()) {
      throw new Error(t('La especificación ha cambiado. Guarda el archivo y actualiza el tablero.'));
    }
    await fs.rename(temporary, expected);
  } finally {
    try { if (staging) await fs.rm(staging, { recursive: true, force: true }); }
    finally { saving.delete(expected); }
  }
}

async function listSpecs(root) {
  let directories;
  try {
    if (!(await fs.lstat(path.join(root, 'specs'))).isDirectory()) return [];
    directories = await listDirectory(root, ['specs']);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const cards = [];
  for (const { name, directory } of directories) {
    if (!directory) continue;
    const entries = await listDirectory(root, ['specs', name]).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = new Set(entries.filter(entry => !entry.directory).map(entry => entry.name));
    if (!files.has('spec.md')) continue;
    const parts = ['specs', name, 'spec.md'];
    const spec = await readMarkdown(root, parts);
    const card = describeSpec(spec.text.replace(/^\uFEFF/u, ''));
    const tasks = !card.status && files.has('tasks.md') ? (await readMarkdown(root, ['specs', name, 'tasks.md'])).text : '';
    cards.push({ ...card, title: name, parts, hash: spec.hash, status: getState(card.status, tasks, files.has('plan.md')) });
  }
  return cards;
}

function escape(text) {
  return String(text).replace(/[&<>"']/gu, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function lanesForCard(status) {
  const names = states.map(([name]) => name);
  return names.includes(status) ? names : [status, ...names];
}

function boardHtml(root, cards, nonce) {
  const lanes = new Map(states.map(([state]) => [state, []]));
  cards.forEach(card => {
    if (!lanes.has(card.status)) lanes.set(card.status, []);
    const options = lanesForCard(card.status).map(name => '<option value="' + escape(name) + '"' +
      (name === card.status ? ' selected' : '') + '>' + escape(t(name)) + '</option>').join('');
    lanes.get(card.status).push('<article draggable="true" data-spec="' + escape(card.parts[1]) +
      '"><h3><button class="spec-title">' + escape(card.title) + '</button></h3><p class="description">' +
      escape(card.description || t('Sin descripción')) + '</p><label>' + escape(t('Estado')) +
      ' <select>' + options + '</select></label></article>');
  });
  const columns = [...lanes].map(([state, items]) =>
    '<section' + (states.some(([name]) => name === state) ? ' data-status="' + escape(state) + '"' : '') +
    '><h2>' + escape(t(state)) + ' <span>' + items.length + '</span></h2>' + items.join('') + '</section>').join('');
  return '<!doctype html><html lang="' + language + '"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'nonce-' + nonce +
    '\'; script-src \'nonce-' + nonce + '\'"><style nonce="' + nonce + '">' +
    'body{margin:0;padding:24px;color:var(--vscode-editor-foreground)}' +
    'header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px}' +
    'h1,h2,h3,p{margin:0}h1{font-size:1.55em}.root{overflow-wrap:anywhere;margin-top:6px;color:var(--vscode-descriptionForeground)}' +
    '.board{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:12px;align-items:start}' +
    'section{min-width:0;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-panel-border);border-radius:6px;padding:10px}' +
    'h2{display:flex;align-items:baseline;justify-content:space-between;gap:6px;font-size:1em;overflow-wrap:anywhere}' +
    'h2 span,.description{color:var(--vscode-descriptionForeground)}' +
    'article{margin-top:8px;padding:10px;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:5px}' +
    'button{font:inherit;cursor:pointer}.spec-title{background:none;color:var(--vscode-textLink-foreground);text-align:left;padding:0;border:0;overflow-wrap:anywhere}' +
    'h3{font-size:1em}.description{margin:6px 0;line-height:1.45;overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3}' +
    'article[draggable=true]{cursor:grab}section.drop-target{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px}' +
    'select{max-width:100%;font:inherit;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border);padding:3px;border-radius:3px}' +
    '#refresh{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;border-radius:3px;padding:5px 9px}' +
    '#refresh:hover{background:var(--vscode-button-hoverBackground)}#notice{color:var(--vscode-errorForeground);margin-block:8px}#notice:empty{display:none}' +
    '</style></head><body><header><div><h1>' + escape(t('Kanban de especificaciones')) + '</h1><p class="root">' +
    escape(root) + '</p></div><button id="refresh">' + escape(t('Actualizar tablero')) + '</button></header>' +
    '<p role="status" id="notice"></p>' + (cards.length ? '<main class="board">' + columns + '</main>' :
      '<p>' + escape(t('Esta carpeta no tiene especificaciones.')) + '</p>') +
    '<script nonce="' + nonce + '">' + '(' + boardScript + ')();' + '</script></body></html>';
}

const boardScript = (function () {
  const api = acquireVsCodeApi();
  const refresh = document.getElementById('refresh');
  const notice = document.getElementById('notice');
  const cards = [...document.querySelectorAll('article')];
  let dragging;
  function setBusy(busy) {
    refresh.disabled = busy;
    for (const card of cards) {
      card.draggable = !busy;
      card.querySelector('select').disabled = busy;
    }
  }
  function move(card, status) {
    if (refresh.disabled) return;
    setBusy(true);
    notice.textContent = '';
    api.postMessage({ action: 'move', spec: card.dataset.spec, status });
  }
  refresh.addEventListener('click', () => {
    setBusy(true);
    api.postMessage({ action: 'refresh' });
  });
  for (const card of cards) {
    const select = card.querySelector('select');
    const original = select.value;
    select.addEventListener('change', () => {
      const status = select.value;
      select.value = original;
      if (status !== original) move(card, status);
    });
    card.querySelector('.spec-title').addEventListener('click', () =>
      api.postMessage({ action: 'open', spec: card.dataset.spec }));
    card.addEventListener('dragstart', event => {
      dragging = card;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', card.dataset.spec);
    });
    card.addEventListener('dragend', () => {
      dragging = undefined;
      document.querySelectorAll('.drop-target').forEach(lane => lane.classList.remove('drop-target'));
    });
  }
  for (const lane of document.querySelectorAll('section[data-status]')) {
    lane.addEventListener('dragover', event => {
      if (!dragging || dragging.parentElement === lane) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      lane.classList.add('drop-target');
    });
    lane.addEventListener('dragleave', event => {
      if (!lane.contains(event.relatedTarget)) lane.classList.remove('drop-target');
    });
    lane.addEventListener('drop', event => {
      if (!dragging) return;
      event.preventDefault();
      lane.classList.remove('drop-target');
      if (dragging.parentElement !== lane) move(dragging, lane.dataset.status);
    });
  }
  addEventListener('message', ({ data }) => {
    if (data.type !== 'error') return;
    notice.textContent = data.text;
    if (data.action !== 'open') setBusy(false);
  });
}).toString();

async function showSpecKitBoard(root, isCurrent) {
  let cards = await listSpecs(root);
  if (!isCurrent()) return;
  const panel = vscode.window.createWebviewPanel('aiChatWorkspacesChat.specKitBoard', t('Kanban de especificaciones'),
    vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] });
  const render = () => { panel.webview.html = boardHtml(root, cards, randomBytes(18).toString('base64')); };
  let disposed = false;
  let updating = false;
  const messages = panel.webview.onDidReceiveMessage(async message => {
    if (disposed || !vscode.workspace.isTrusted) return;
    try {
      if (message?.action === 'refresh' || message?.action === 'move') {
        if (updating) return;
        updating = true;
        try {
          if (message.action === 'move') {
            const card = cards.find(entry => entry.parts[1] === message.spec);
            if (!card) throw new Error(t('Actualiza el tablero antes de volver a guardar.'));
            await saveStatus(root, card, message.status);
          }
          cards = await listSpecs(root);
          if (!disposed) render();
        } finally { updating = false; }
      } else if (message?.action === 'open' && typeof message.spec === 'string') {
        const card = cards.find(entry => entry.parts[1] === message.spec);
        if (!card) return;
        const { target } = await readMarkdown(root, card.parts);
        if (!disposed) await vscode.window.showTextDocument(vscode.Uri.file(target));
      }
    } catch (error) {
      if (!disposed) void panel.webview.postMessage({ type: 'error', action: message?.action, text: error.message });
    }
  });
  panel.onDidDispose(() => { disposed = true; messages.dispose(); });
  render();
}

module.exports = { showSpecKitBoard, listSpecs, boardHtml, setStatus, saveStatus };
