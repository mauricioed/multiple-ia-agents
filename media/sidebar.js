'use strict';
const api = acquireVsCodeApi();
const sidebarT = ChatI18n.translator(document.documentElement.lang);
const sidebarCalls = new Map(); let sidebarSequence = 0; let filesSignature; let chatSignature;
const chatsNode = document.getElementById('chats'); const filesNode = document.getElementById('files');
const vaultSection = document.getElementById('vault-section');
const vaultFiles = document.getElementById('vault-files'); let vaultSignature;
const folderLoaders = new WeakMap(); let treeOperation = 0;
const renderedEntries = new WeakMap();
function sidebarElement(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function sidebarRequest(action, data = {}) {
  return new Promise((resolve, reject) => { const requestId = ++sidebarSequence; sidebarCalls.set(requestId, {resolve, reject}); api.postMessage({action, requestId, ...data}); });
}
function sidebarError(error) { document.getElementById('sidebar-notice').textContent = error.message; }
const filesTitle = document.getElementById('files-title');
const filesTitleText = sidebarElement('span', filesTitle.textContent, 'files-title-text');
const treeControls = sidebarElement('span', undefined, 'tree-controls');
function treeButton(icon, title, action) {
  const node = sidebarElement('button'); node.type = 'button'; node.title = title; node.setAttribute('aria-label', title);
  node.append(chatIcon(icon));
  node.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); Promise.resolve().then(action).catch(sidebarError); });
  node.addEventListener('keydown', event => event.stopPropagation());
  return node;
}
const collapseTree = treeButton('collapseAll', sidebarT('Contraer todo el árbol'), () => {
  treeOperation++; expandTree.disabled = false; searchOpened.clear();
  for (const branch of filesNode.querySelectorAll('details.folder')) branch.open = false;
});
const expandTree = treeButton('expandAll', sidebarT('Expandir todo el árbol'), async () => {
  const operation = ++treeOperation; expandTree.disabled = true;
  filesNode.closest('details').open = true;
  async function expand(branch) {
    if (operation !== treeOperation || !branch.isConnected) return;
    branch.open = true; await folderLoaders.get(branch)?.();
    if (operation !== treeOperation || !branch.isConnected) return;
    for (const child of branch.querySelector(':scope > .children').children) if (child.matches('details.folder')) await expand(child);
  }
  try { for (const root of filesNode.children) if (root.matches('details.folder')) await expand(root); }
  finally { if (operation === treeOperation) expandTree.disabled = false; }
});
const refreshFiles = treeButton('refresh', sidebarT('Refrescar archivos del chat'), () => sidebarRequest('refreshFiles'));
expandTree.disabled = true; collapseTree.disabled = true; refreshFiles.disabled = true;
const specKitMenu = sidebarElement('div', undefined, 'spec-kit-menu');
specKitMenu.id = 'spec-kit-menu';
specKitMenu.setAttribute('popover', 'auto');
specKitMenu.setAttribute('role', 'menu');
specKitMenu.setAttribute('aria-label', 'Spec Kit');


let initializingSpecKit = false;
function updateSpecKitButton() {
  initializeSpecKit.disabled = !searchContext || initializingSpecKit;
}

function isCurrentSpecKitContext(context) {
  return searchContext?.sessionId === context.sessionId && searchContext?.rootPath === context.rootPath;
}

function showSpecKitMenu(options, context) {
  specKitMenu.replaceChildren();
  function addItem(label, command, integration) {
    const button = sidebarElement('button', label);
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.tabIndex = -1;
    button.addEventListener('click', async () => {
      specKitMenu.hidePopover();
      initializeSpecKit.focus();
      if (!isCurrentSpecKitContext(context)) return;
      initializingSpecKit = true;
      updateSpecKitButton();
      try {
        await sidebarRequest('initializeSpecKit', { ...context, command, integration });
      } catch (error) {
        sidebarError(error);
      } finally {
        initializingSpecKit = false;
        updateSpecKitButton();
      }
    });
    specKitMenu.append(button);
  }

  for (const { label, action } of options.items) {
    if (action !== 'setup') {
      addItem(label, action);
      continue;
    }
    const heading = sidebarElement('div', label, 'spec-kit-menu-heading');
    heading.setAttribute('role', 'presentation');
    specKitMenu.append(heading);
    for (const [value, name] of [['codex', 'Codex'], ['claude', 'Claude'], ['both', sidebarT('Codex y Claude')]]) {
      addItem(name, action, value);
    }
  }

  const anchor = initializeSpecKit.getBoundingClientRect();
  const spaceBelow = window.innerHeight - anchor.bottom;
  const openAbove = spaceBelow < 180 && anchor.top > spaceBelow;
  specKitMenu.style.top = openAbove ? 'auto' : anchor.bottom + 'px';
  specKitMenu.style.bottom = openAbove ? window.innerHeight - anchor.top + 'px' : 'auto';
  specKitMenu.style.right = Math.max(4, window.innerWidth - anchor.right) + 'px';
  specKitMenu.style.maxHeight = Math.max(spaceBelow, openAbove ? anchor.top : 0) - 4 + 'px';
  if (!specKitMenu.isConnected) document.body.append(specKitMenu);
  initializeSpecKit.popoverTargetElement = specKitMenu;
  specKitMenu.showPopover({ source: initializeSpecKit });
  specKitMenu.querySelector('button').focus();
}

const initializeSpecKit = treeButton('constructionKit', 'Spec Kit', async () => {
  if (specKitMenu.matches(':popover-open')) {
    specKitMenu.hidePopover();
    return;
  }
  if (!searchContext || initializingSpecKit) return;
  document.getElementById('sidebar-notice').textContent = '';
  const context = searchContext;
  initializingSpecKit = true;
  updateSpecKitButton();
  let options;
  try {
    options = await sidebarRequest('initializeSpecKit', context);
  } finally {
    initializingSpecKit = false;
    updateSpecKitButton();
  }
  if (options?.items.length && isCurrentSpecKitContext(context)) showSpecKitMenu(options, context);
});
initializeSpecKit.setAttribute('aria-haspopup', 'menu');
initializeSpecKit.setAttribute('aria-controls', specKitMenu.id);
initializeSpecKit.setAttribute('aria-expanded', 'false');
initializeSpecKit.disabled = true;
specKitMenu.addEventListener('beforetoggle', event => {
  initializeSpecKit.setAttribute('aria-expanded', String(event.newState === 'open'));
});
specKitMenu.addEventListener('keydown', event => {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (event.key === 'Tab') {
    specKitMenu.hidePopover();
    initializeSpecKit.focus();
  }
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const items = [...specKitMenu.querySelectorAll('button')];
  const index = items.indexOf(document.activeElement);
  if (event.key === 'Home') items[0].focus();
  else if (event.key === 'End') items.at(-1).focus();
  else items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
});
treeControls.append(initializeSpecKit, expandTree, collapseTree, refreshFiles); filesTitle.replaceChildren(filesTitleText, treeControls);
const fileSearch = sidebarElement('input', undefined, 'file-search');
fileSearch.type = 'search';
fileSearch.maxLength = 256;
fileSearch.placeholder = sidebarT('Escribe un nombre, una ruta o texto del archivo');
fileSearch.setAttribute('aria-label', fileSearch.placeholder);
fileSearch.hidden = true;
const searchStatus = sidebarElement('p', '', 'empty');
searchStatus.setAttribute('role', 'status');
searchStatus.hidden = true;
filesNode.before(fileSearch, searchStatus);
const treePaths = new WeakMap();
const searchMatches = new Set();
const searchOpened = new Set();
let filesReady;
let searchContext;
let searchTimer;
let searchOperation = 0;
async function revealSearchMatches(results, current, preserveExpansion) {
  const paths = new Set();
  const folders = new Set();
  for (const { segments } of results) {
    paths.add(segments.join('/'));
    for (let depth = 0; depth < segments.length; depth++) folders.add(segments.slice(0, depth).join('/'));
  }
  for (const branch of searchOpened) {
    if (preserveExpansion || folders.has(treePaths.get(branch))) continue;
    branch.open = false;
    searchOpened.delete(branch);
  }
  async function reveal(container) {
    for (const node of container.children) {
      if (!current() || !container.isConnected) return;
      const path = treePaths.get(node);
      const load = folderLoaders.get(node);
      if (load && folders.has(path)) {
        if (preserveExpansion && !node.open) continue;
        if (!node.open) searchOpened.add(node);
        node.open = true;
        await load();
        if (current() && node.open) await reveal(node.querySelector(':scope > .children'));
      } else if (!load && paths.has(path)) {
        const match = node.classList.contains?.('plan-file') ? node.querySelector('.file-row') : node;
        match.classList.add('search-match');
        searchMatches.add(match);
      }
    }
  }
  await reveal(filesNode);
}
function updateFileSearch(preserveExpansion = false) {
  clearTimeout(searchTimer);
  const operation = ++searchOperation;
  const query = fileSearch.value.trim();
  for (const match of searchMatches) match.classList.remove('search-match');
  searchMatches.clear();
  searchStatus.hidden = !query;
  searchStatus.textContent = query ? sidebarT('Buscando archivos…') : '';
  if (!searchContext || !query) return;
  const expansion = treeOperation;
  const current = () => operation === searchOperation;
  searchTimer = setTimeout(async () => {
    try {
      const { results, partial } = await sidebarRequest('searchFiles', { ...searchContext, query });
      await filesReady;
      if (!current()) return;
      await revealSearchMatches(results, () => current() && expansion === treeOperation, preserveExpansion);
      if (!current()) return;
      searchStatus.textContent = partial ? sidebarT('Búsqueda parcial de archivos')
        : results.length ? '' : sidebarT('No hay archivos que coincidan');
      searchStatus.hidden = !searchStatus.textContent;
    } catch (error) {
      if (operation === searchOperation) searchStatus.textContent = error.message;
    }
  }, 200);
}
fileSearch.addEventListener('input', () => updateFileSearch());
fileSearch.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !fileSearch.value) return;
  event.preventDefault();
  fileSearch.value = '';
  updateFileSearch();
});
function renderChats(state) {
  const signature = JSON.stringify([state.activeId, state.sessions]); if (signature === chatSignature) return; chatSignature = signature;
  const focusedId = chatsNode.contains(document.activeElement) ? document.activeElement.dataset.chatId : undefined;
  chatsNode.replaceChildren();
  for (const session of state.sessions) {
    const selected = session.id === state.activeId;
    const row = sidebarElement('div', undefined, 'chat-row' + (selected ? ' selected' : ''));
    const button = sidebarElement('button', undefined, 'chat-select'); button.type = 'button'; button.title = session.root; button.dataset.chatId = session.id;
    if (selected) button.setAttribute('aria-current', 'true');
    const label = sidebarElement('span', undefined, 'chat-label');
    const heading = sidebarElement('span', undefined, 'chat-heading');
    heading.append(sidebarElement('span', session.name, 'chat-name'));
    if (selected) heading.append(sidebarElement('small', sidebarT('Activo'), 'chat-status'));
    label.append(heading);
    button.append(chatIcon(session.mode === 'terminal' ? 'terminal' : 'chat'), label);
    button.addEventListener('click', () => sidebarRequest('select', {sessionId: session.id}).catch(sidebarError));
    const close = sidebarElement('button', undefined, 'chat-close'); close.type = 'button'; close.title = sidebarT('Cerrar sesión'); close.setAttribute('aria-label', sidebarT('Cerrar sesión') + ': ' + session.name); close.append(chatIcon('close'));
    close.addEventListener('click', () => sidebarRequest('close', {sessionId: session.id}).catch(sidebarError));
    row.append(button, close); chatsNode.append(row);
  }
  if (!state.sessions.length) chatsNode.append(sidebarElement('p', sidebarT('Selecciona o crea un chat para explorar sus archivos.'), 'empty'));
  if (focusedId) [...chatsNode.querySelectorAll('[data-chat-id]')].find(node => node.dataset.chatId === focusedId)?.focus();
}
function fileGlyph(entry) {
  if (entry.iconUrl) { const image = sidebarElement('img', undefined, 'ui-icon'); image.src = entry.iconUrl; image.alt = ''; return image; }
  const glyph = chatIcon(entry.directory ? 'folder' : 'file'); glyph.classList.add(entry.directory ? 'folder-icon' : entry.markdown ? 'markdown-icon' : 'file-icon'); return glyph;
}
const vaultStatusIcon = document.getElementById('vault-sync');
const vaultControls = sidebarElement('span', undefined, 'tree-controls');
let vaultSelection;
function selectVault(entry, row) {
  vaultSelection?.row.removeAttribute('aria-current');
  vaultSelection = { entry, row };
  row.setAttribute('aria-current', 'true');
}
const createVault = treeButton('add', sidebarT('Crear archivo o carpeta'), async () => {
  if (!vaultRoot || createVault.disabled) return;
  createVault.disabled = true;
  try {
    const selected = vaultSelection?.row;
    const selection = selected?.isConnected ? vaultSelection.entry : undefined;
    await sidebarRequest('vaultCreate', { vaultRoot, selection });
  } finally { createVault.disabled = false; }
});
vaultStatusIcon.before(vaultControls);
vaultControls.append(createVault, vaultStatusIcon, treeButton('refresh', sidebarT('Refrescar el Vault'), () => sidebarRequest('refreshVault')));
let vaultRoot; let vaultChatId; let vaultStatusRequest;

function showVaultStatus(status) {
  const labels = {
    synced: sidebarT('Sin cambios locales desde la última sincronización confirmada'),
    pending: sidebarT('Cambios locales pendientes de sincronizar'),
    unknown: sidebarT('Sin sincronización confirmada')
  };
  vaultStatusIcon.dataset.status = status;
  vaultStatusIcon.replaceChildren(status === 'synced' ? chatIcon('check') : status === 'pending' ? '↻' : '?');
  const label = `${sidebarT('Sincronizar')} · ${labels[status]}`;
  vaultStatusIcon.title = label;
  vaultStatusIcon.setAttribute('aria-label', label);
}
vaultStatusIcon.addEventListener('click', async event => {
  event.preventDefault();
  event.stopPropagation();
  if (!vaultRoot || vaultStatusIcon.disabled) return;
  vaultStatusIcon.disabled = true;
  try {
    document.getElementById('sidebar-notice').textContent = '';
    await sidebarRequest('vaultSync', { vaultRoot });
  } catch (error) { sidebarError(error); }
  finally { vaultStatusIcon.disabled = false; void refreshVaultStatus(); }
});
async function refreshVaultStatus() {
  const root = vaultRoot;
  if (!root || document.hidden || vaultStatusRequest === root) return;
  vaultStatusRequest = root;
  try {
    const status = await sidebarRequest('vaultStatus', { vaultRoot: root });
    if (vaultRoot === root) showVaultStatus(status);
  } catch {
    if (vaultRoot === root) showVaultStatus('unknown');
  } finally {
    if (vaultStatusRequest === root) vaultStatusRequest = undefined;
  }
}
document.addEventListener('visibilitychange', () => { void refreshVaultStatus(); });
setInterval(() => { void refreshVaultStatus(); }, 5000);
function entryKey(entry) {
  return JSON.stringify([entry.rootPath, entry.segments, entry.directory]);
}

async function refreshTree(container, entries, restoreFolder, preserve, current) {
  const previous = new Map();
  const nextSearchOpened = [];
  let selection;
  if (preserve) {
    for (const row of container.querySelectorAll('details.folder, .file-row')) {
      const entry = renderedEntries.get(row);
      previous.set(entryKey(entry), {
        open: row.open,
        loaded: row.matches('details.folder') && row.querySelector(':scope > .children').hasChildNodes(),
        searchOpened: searchOpened.has(row),
        selected: vaultSelection?.row === row || vaultSelection?.row?.parentElement === row
      });
    }
  }

  async function restore(entry) {
    const saved = previous.get(entryKey(entry));
    const node = renderFile(entry, restoreFolder, preserve ? !!saved?.open : undefined);
    if (saved?.selected) selection = { entry, row: entry.directory
      ? node.querySelector(':scope > summary')
      : node.matches('.file-row') ? node : node.querySelector('.file-row') };
    if (saved?.searchOpened && saved.open) nextSearchOpened.push(node);
    if (current() && (node.open || saved?.loaded)) await folderLoaders.get(node)?.(false, restore);
    return node;
  }

  const nodes = await Promise.all(entries.map(restore));
  if (!current()) return;
  if (container === filesNode) {
    searchOpened.clear();
    for (const node of nextSearchOpened) searchOpened.add(node);
  } else {
    vaultSelection = undefined;
    if (selection) selectVault(selection.entry, selection.row);
    for (const node of nodes) {
      const inserts = node.matches('.vault-file') ? [node.querySelector('.vault-insert')] : node.querySelectorAll('.vault-insert');
      for (const insert of inserts) insert.disabled = !vaultChatId;
    }
  }
  container.replaceChildren(...nodes);
}

function renderFile(entry, restoreFolder = [], open) {
  if (entry.directory) {
    const branch = sidebarElement('details', undefined, 'folder');
    const summary = sidebarElement('summary'); summary.title = [entry.rootPath, ...entry.segments].join('/');
    const icon = fileGlyph(entry); summary.append(icon, sidebarElement('span', entry.name || entry.rootPath.split(/[\\/]/u).filter(Boolean).at(-1)));
    const children = sidebarElement('div', undefined, 'children'); branch.append(summary, children);
    let loaded = false; let loading; let openedByUser = false;
    async function loadChildren(rememberFolder = false, renderChild = child => renderFile(child)) {
      if (loading) await loading;
      if (loaded && !rememberFolder) return;
      loading = (async () => {
        const values = await sidebarRequest('list', { parent: entry, rememberFolder });
        if (!loaded) children.replaceChildren(...await Promise.all(values.map(renderChild)));
        loaded = true;
      })();
      try { await loading; } finally { loading = undefined; }
    }
    folderLoaders.set(branch, loadChildren);
    renderedEntries.set(branch, entry);
    if (!entry.vault) treePaths.set(branch, entry.segments.join('/'));
    if (entry.vault) summary.addEventListener('click', () => {
      selectVault(entry, summary);
      openedByUser = !branch.open;
    });
    branch.addEventListener('toggle', () => {
      if (entry.iconUrl) icon.src = branch.open ? entry.expandedIconUrl || entry.iconUrl : entry.iconUrl;
      if (branch.open && branch.isConnected) loadChildren(openedByUser).catch(sidebarError);
      openedByUser = false;
    });
    branch.open = open ?? (entry.root || (entry.vault && entry.segments.every((segment, index) => restoreFolder[index] === segment)));
    if (entry.iconUrl && branch.open) icon.src = entry.expandedIconUrl || entry.iconUrl;
    return branch;
  }
  const fileLabel = entry.name;
  const button = sidebarElement('button', undefined, 'file-row'); button.type = 'button'; button.title = fileLabel;
  button.append(fileGlyph(entry), sidebarElement('span', fileLabel));
  if (!entry.vault) treePaths.set(button, entry.segments.join('/'));
  renderedEntries.set(button, entry);
  const openFile = () => sidebarRequest('open', {entry, preview: !!entry.markdown}).catch(sidebarError);
  button.addEventListener('click', () => {
    if (entry.vault) selectVault(entry, button);
    if (!entry.markdown) openFile();
  });
  button.addEventListener('dblclick', () => { if (entry.markdown) openFile(); });
  button.addEventListener('keydown', event => { if (event.key === 'Enter' && entry.markdown) { event.preventDefault(); openFile(); } });
  if (!entry.vault && entry.name === 'plan.md') {
    const row = sidebarElement('div', undefined, 'plan-file');
    treePaths.set(row, treePaths.get(button));
    const preview = treeButton('planPreview', sidebarT('Abrir análisis del plan'), async () => {
      preview.disabled = true;
      try { await sidebarRequest('previewPlan', { entry }); }
      finally { preview.disabled = false; }
    });
    row.append(button, preview);
    return row;
  }
  if (!entry.vault || !entry.markdown) return button;
  const label = sidebarT('Insertar Markdown en el chat activo');
  const insert = sidebarElement('button', undefined, 'vault-insert');
  insert.type = 'button';
  insert.title = label;
  insert.setAttribute('aria-label', label);
  insert.append(chatIcon('copy'));
  insert.disabled = !vaultChatId;
  insert.addEventListener('click', () => sidebarRequest('vaultInsert', { entry, sessionId: vaultChatId }).catch(sidebarError));
  const row = sidebarElement('div', undefined, 'vault-file');
  const trash = sidebarElement('button', undefined, 'vault-trash');
  trash.type = 'button';
  trash.title = sidebarT('Mover a la papelera');
  trash.setAttribute('aria-label', sidebarT('Mover «{0}» a la papelera', entry.name));
  trash.append(chatIcon('trash'));
  trash.addEventListener('click', async () => {
    trash.disabled = true;
    try { await sidebarRequest('vaultTrash', { entry }); }
    catch (failure) { sidebarError(failure); }
    finally { trash.disabled = false; }
  });
  row.append(button, insert, trash);
  return row;
}
async function renderVault(state) {
  const nextRoot = state.vault?.root;
  const preserve = !!nextRoot && vaultRoot === nextRoot && vaultFiles.hasChildNodes();
  if (vaultRoot !== nextRoot) showVaultStatus('unknown');
  vaultRoot = nextRoot;
  vaultChatId = state.vaultChatId;
  for (const insert of vaultFiles.querySelectorAll('.vault-insert')) insert.disabled = !vaultChatId;
  const signature = JSON.stringify([state.vault?.root, state.vaultRevision]);
  if (signature === vaultSignature) return;
  vaultSignature = signature;
  vaultSection.hidden = !state.vault;
  if (!preserve) {
    vaultSelection = undefined;
    vaultFiles.replaceChildren();
  }
  if (!state.vault) return;
  void refreshVaultStatus();
  try {
    const entries = await sidebarRequest('list', { vaultRoot: state.vault.root });
    if (signature === vaultSignature) await refreshTree(vaultFiles, entries, state.vaultFolder ?? [], preserve, () => signature === vaultSignature);
  } catch (failure) {
    if (signature === vaultSignature) { vaultSignature = undefined; sidebarError(failure); }
  }
}
async function renderSidebar(state) {
  if (vaultSection) void renderVault(state);
  renderChats(state); filesTitleText.textContent = state.activeName || sidebarT('Archivos del chat');
  const signature = JSON.stringify([state.activeId, state.activeRoot, state.revision]); if (filesSignature === signature) return; filesSignature = signature;
  treeOperation++;
  const sameContext = searchContext?.sessionId === state.activeId && searchContext?.rootPath === state.activeRoot;
  const preserve = sameContext && filesNode.hasChildNodes();
  if (!sameContext) {
    if (specKitMenu.isConnected) specKitMenu.hidePopover();
    searchOpened.clear();
    fileSearch.value = '';
  }
  searchContext = state.activeId && state.activeRoot ? { sessionId: state.activeId, rootPath: state.activeRoot } : undefined;
  fileSearch.hidden = !searchContext;
  expandTree.disabled = collapseTree.disabled = refreshFiles.disabled = !searchContext;
  updateSpecKitButton();
  if (!preserve || !state.activeId) filesNode.replaceChildren();
  filesReady = state.activeId ? sidebarRequest('list').then(entries => {
    if (filesSignature === signature) return refreshTree(filesNode, entries, [], preserve, () => filesSignature === signature);
  }).catch(error => {
    if (filesSignature === signature) { filesSignature = undefined; sidebarError(error); }
  }) : undefined;
  updateFileSearch(preserve);
  if (!state.activeId) filesNode.append(sidebarElement('p', sidebarT('Selecciona o crea un chat para explorar sus archivos.'), 'empty'));
  await filesReady;
}
window.addEventListener('message', event => {
  const message = event.data;
  if (message?.type === 'sidebar') renderSidebar(message).catch(sidebarError);
  if (message?.type === 'sidebarReply') { const call = sidebarCalls.get(message.requestId); if (!call) return; sidebarCalls.delete(message.requestId); message.error ? call.reject(new Error(message.error)) : call.resolve(message.result); }
});

if (!document.getElementById('source-control')) api.postMessage({type: 'ready'});
