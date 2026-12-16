'use strict';
const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { generatePlan, showPlanReview, applyPreview, workspaceChanges } = require('./spec-kit-plan');
const { showSpecKitBoard } = require('./spec-kit-board');
const core = require('./core');
const { missingVaultPath } = require('./github-vault');
const { randomBytes } = require('node:crypto');
const { FileIcons } = require('./file-icons');
const { t, language } = require('./i18n');
const execSpecify = promisify(execFile);

async function runSpecify(root, args) {
  try {
    await execSpecify('specify', args, { cwd: root, timeout: 120000, windowsHide: true });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(t('Instala Specify CLI y comprueba que specify esté en PATH.'));
    if (process.platform === 'win32' && error.syscall?.startsWith('spawn') &&
        ['UNKNOWN', 'EACCES', 'EPERM'].includes(error.code)) {
      throw new Error(t('Windows no pudo ejecutar Specify CLI. Ejecuta specify --version en la terminal de VS Code. Si Control de aplicaciones lo bloquea, solicita al administrador que autorice specify.exe.'));
    }
    throw new Error(t('Error al inicializar Spec Kit en {0}. {1}', root,
      error.stderr?.trim().slice(-1200) || error.stdout?.trim().slice(-1200) || error.message));
  }
}

async function existingEntry(target) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const { SourceControl } = require('./source-control');

class Sidebar {
  constructor(manager, extensionUri) { this.manager = manager; this.extensionUri = extensionUri; }
  resolveWebviewView(view) {
    // VS Code merges the single view into its container and hides the description.
    view.title = 'v' + require('../package.json').version;
    this.git?.dispose();
    this.git = new SourceControl(vscode, this.manager, () => view.webview.postMessage({ type: 'gitChanged' }));
    view.onDidDispose?.(() => { if (this.view === view) this.git.dispose(); });
    this.view = view; this.icons = new FileIcons();
    const nonce = randomBytes(18).toString('base64');
    const asset = name => view.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', name));
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media'), ...this.icons.roots()] };
    view.webview.onDidReceiveMessage(message => { void this.handle(message); });
    view.webview.html = `<!doctype html><html lang="${language}"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${view.webview.cspSource}; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${asset('sidebar.css')}"></head><body><details class="section" open><summary>${t('Chats')}</summary><nav id="chats" aria-label="${t('Chats')}"></nav></details><details class="section" open><summary id="files-title">${t('Archivos del chat')}</summary><nav id="files" aria-label="${t('Archivos del chat activo')}"></nav></details><details class="section" id="source-control" open><summary><span class="files-title-text">${t('Control de código fuente')}</span><span class="tree-controls"></span></summary><div id="git-note" role="status"></div><div id="git-body"></div></details><details id="vault-section" class="section" open hidden><summary><span class="files-title-text">GitHub Markdown Vault</span><button type="button" id="vault-sync" class="vault-sync" aria-label="${t('Sincronizar')}"></button></summary><nav id="vault-files" aria-label="GitHub Markdown Vault"></nav></details><p id="sidebar-notice" role="status"></p><script nonce="${nonce}" src="${asset('i18n.js')}"></script><script nonce="${nonce}" src="${asset('icons.js')}"></script><script nonce="${nonce}" src="${asset('sidebar.js')}"></script><script nonce="${nonce}" src="${asset('source-control.js')}"></script></body></html>`;
    view.onDidChangeVisibility(() => { if (view.visible) this.publish(); });
  }
  publish() {
    const sessions = this.manager.sessions.filter(session => !session.closed).map(({ id, name, root, mode }) => ({ id, name, root, mode }));
    const active = this.manager.sessions.find(s => s.id === this.manager.activeId && !s.closed);
    this.view?.webview.postMessage({ type: 'sidebar', activeId: active?.id, activeRoot: active?.root, activeName: active?.name, vaultChatId: this.manager.supportsVaultChat?.(active) ? active.id : undefined,
      vault: this.manager.vault?.active, vaultFolder: this.manager.vault?.lastFolder, vaultRevision: this.vaultRevision || 0, revision: this.revision || 0, sessions });
  }
  refreshFiles() { this.revision = (this.revision || 0) + 1; return this.publish(); }
  refreshVault() { this.vaultRevision = (this.vaultRevision || 0) + 1; return this.publish(); }
  vaultEntry(vault, segments, entry) {
    return { ...entry, vault: true, rootPath: vault.root, segments };
  }
  async vaultChildren(rootPath, parent, rememberFolder = false) {
    const vault = this.manager.vault?.active;
    if (!vault || rootPath !== vault.root) return [];
    const root = await this.manager.vault.localRoot(vault, true);
    if (!root) return [];
    if (!parent) return [this.vaultEntry(vault, [], { name: vault.name, directory: true, root: true })];
    try {
      const target = await this.vaultTarget(root, parent.segments);
      const segments = path.relative(root, target).split(path.sep).filter(Boolean);
      const entries = await core.listDirectory(root, segments);
      if (rememberFolder) await this.manager.vault.rememberFolder(vault.root, segments);
      return entries.filter(entry => entry.name.toLowerCase() !== '.git' && (entry.directory || entry.markdown)).map(entry => this.vaultEntry(vault, [...segments, entry.name], entry));
    } catch (error) {
      if (missingVaultPath(error)) return [];
      throw error;
    }
  }
  async vaultTarget(root, segments) {
    const target = await core.resolveEntry(root, segments);
    if (path.relative(root, target).split(path.sep).some(segment => segment.toLowerCase() === '.git')) {
      throw new Error(t('Ruta de archivo no válida.'));
    }
    return target;
  }
  async createVaultEntry(vaultRoot, selection) {
    const vault = this.manager.vault?.active;
    const checkVault = () => {
      if (!vault || vault.root !== vaultRoot || this.manager.vault.active?.root !== vaultRoot ||
          (selection && (selection.rootPath !== vaultRoot || !Array.isArray(selection.segments)))) {
        throw new Error(t('La b\u00f3veda activa ha cambiado.'));
      }
    };
    checkVault();
    const segments = selection ? selection.segments.slice(0, selection.directory ? undefined : -1) : [];
    const choices = [
      { label: t('Nuevo archivo Markdown'), directory: false },
      { label: t('Nueva carpeta'), directory: true }
    ];
    const choice = await vscode.window.showQuickPick(choices, { placeHolder: t('Crear en GitHub Markdown Vault') });
    if (!choice) return;
    const validateInput = value => {
      const candidate = value.trim();
      if (!candidate || /[<>:"/\\|?*\x00-\x1f]|[.]$/u.test(candidate) ||
          /^(?:\.git$|(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:[ .]|$))/iu.test(candidate)) {
        return t('Escribe un nombre de archivo o carpeta v\u00e1lido.');
      }
    };
    const name = await vscode.window.showInputBox({
      prompt: t('Nombre en {0}', segments.join('/') || vault.name),
      validateInput
    });
    if (name === undefined) return;
    const invalidName = validateInput(name);
    if (invalidName) throw new Error(invalidName);
    checkVault();
    const root = await this.manager.vault.localRoot(vault);
    const parent = await this.vaultTarget(root, segments);
    const label = name.trim();
    const filename = choice.directory || /\.(md|markdown)$/iu.test(label) ? label : label + '.md';
    const target = path.join(parent, filename);
    checkVault();
    try {
      if (choice.directory) await fs.mkdir(target);
      else await fs.writeFile(target, '', { flag: 'wx' });
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(t('Ya existe un archivo o una carpeta con ese nombre.'));
      throw error;
    }
    try {
      if (this.manager.vault.active?.root === vaultRoot) await this.manager.vault.rememberFolder(vaultRoot, segments);
    } finally {
      this.refreshVault();
    }
  }
  async openVault(entry, preview) {
    const vault = this.manager.vault?.active;
    if (!vault || vault.root !== entry.rootPath) return;
    const root = await this.manager.vault.localRoot(vault, true);
    if (!root) return;
    const target = await this.vaultTarget(root, entry.segments);
    return this.manager.fileTree.openPath({ root }, entry.segments, target, preview);
  }
  async vaultFileForTrash(entry) {
    const vault = this.manager.vault?.active;
    if (!entry?.vault || !vault || entry.rootPath !== vault.root) throw new Error(t('La bóveda activa ha cambiado.'));
    const root = await this.manager.vault.localRoot(vault);
    const segments = entry.segments;
    const target = await this.vaultTarget(root, segments);
    if (!segments?.length || path.relative(path.join(root, ...segments), target) ||
        !/\.(md|markdown)$/iu.test(target) || !(await fs.lstat(target)).isFile()) {
      throw new Error(t('Selecciona un archivo Markdown dentro de GitHub Markdown Vault.'));
    }
    return target;
  }

  async trashVaultFile(entry) {
    await this.vaultFileForTrash(entry);
    const move = t('Mover a la papelera');
    const choice = await vscode.window.showWarningMessage(
      t('¿Mover «{0}» a la papelera?', entry.segments.join('/')), { modal: true }, move);
    if (choice !== move) return false;
    const confirmed = await this.vaultFileForTrash(entry);
    await vscode.workspace.fs.delete(vscode.Uri.file(confirmed), { recursive: false, useTrash: true });
    await this.refreshVault();
    return true;
  }

  async previewPlan(entry) {
    const session = this.manager.fileTree.activeSession();
    const isCurrent = () => {
      const active = this.manager.fileTree.activeSession();
      return vscode.workspace.isTrusted && !!active && active.id === session?.id && active.root === session.root;
    };
    if (!vscode.workspace.isTrusted) throw new Error(t('Confía en el espacio de trabajo para generar el análisis del plan.'));
    if (!session || entry?.sessionId !== session.id || entry.rootPath !== session.root ||
        entry.vault || entry.directory || !Array.isArray(entry.segments) || entry.segments.at(-1) !== 'plan.md' ||
        entry.segments.some(segment => typeof segment !== 'string' || segment.includes('/'))) {
      throw new Error(t('Selecciona el documento de Spec Kit dentro de la carpeta del chat.'));
    }
    const root = await fs.realpath(session.root);
    const planPath = entry.segments.join('/');
    await core.resolveEntry(root, entry.segments);
    if (!isCurrent()) return;
    const regenerate = async sourceRoot => {
      if (!isCurrent()) throw new Error(t('Vuelve al chat de origen para regenerar el análisis del plan.'));
      let proposal;
      await this.runSpecKitJob(root, () => generatePlan(this.manager, session, root, true, isCurrent,
        result => { proposal = result; }, planPath, sourceRoot));
      return proposal;
    };
    showPlanReview(root, { planPath }, regenerate, undefined, async (files, sourceRoot) => {
      await this.runSpecKitJob(sourceRoot, () => applyPreview(sourceRoot, files, isCurrent));
      this.refreshFiles();
    }, (lastCommit, sourceRoot) => workspaceChanges(sourceRoot, lastCommit), async currentRoot => {
      if (!isCurrent()) return;
      const picked = await vscode.window.showOpenDialog({
        defaultUri: vscode.Uri.file(currentRoot), canSelectFiles: false, canSelectFolders: true,
        canSelectMany: false, openLabel: t('Elegir carpeta de código')
      });
      if (!isCurrent() || picked?.[0]?.scheme !== 'file') return;
      return fs.realpath(picked[0].fsPath);
    });
  }

  async initializeSpecKit(sessionId, rootPath, command, integration) {
    const activeSession = () => this.manager.fileTree.activeSession();
    const isCurrent = () => {
      const session = activeSession();
      return !!session && session.id === sessionId && session.root === rootPath && vscode.workspace.isTrusted;
    };
    if (!vscode.workspace.isTrusted) throw new Error(t('Confía en el workspace para inicializar Spec Kit.'));
    if (!rootPath || !isCurrent()) return;
    const session = activeSession();
    const root = await fs.realpath(session.root);
    const config = await existingEntry(path.join(root, '.specify'));
    if (config && !config.isDirectory()) throw new Error(t('Ya existe una entrada .specify en {0}.', root));
    if (!isCurrent()) return;
    const items = config
      ? [{ label: t('Configurar agentes de integración de Spec Kit'), action: 'setup' }]
      : [{ label: t('Inicializar Spec Kit'), action: 'setup' }];
    items.unshift({ label: t('Kanban de especificaciones de Spec Kit'), action: 'kanban' });
    if (command === undefined) return { items };
    const item = items.find(option => option.action === command);
    if (!item) throw new Error(t('La acción de Spec Kit ya no está disponible.'));
    if (item.action === 'kanban') return showSpecKitBoard(root, isCurrent);
    const agents = integration === 'both' ? ['codex', 'claude']
      : ['codex', 'claude'].includes(integration) ? [integration] : [];
    if (!agents.length) throw new Error(t('Selecciona las integraciones de Spec Kit'));
    const title = item.label;
    return this.runSpecKitJob(root, () => vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title
    }, async () => {
      if (!isCurrent()) return;
      if (config) await this.configureExistingSpecKit(root, agents, isCurrent);
      else await this.installSpecKit(root, agents, isCurrent);
      this.refreshFiles();
      if (isCurrent()) void vscode.window.showInformationMessage(t('Spec Kit configurado en {0}.', root));
    }));
  }

  async runSpecKitJob(root, operation) {
    this.specKitJobs ??= new Set();
    if (this.specKitJobs.has(root)) throw new Error(t('Ya hay una operación de Spec Kit en esta carpeta.'));
    this.specKitJobs.add(root);
    try { return await operation(); } finally { this.specKitJobs.delete(root); }
  }

  async configureExistingSpecKit(root, agents, isCurrent) {
    const folder = path.join(root, '.specify');
    if (!(await existingEntry(folder))?.isDirectory()) throw new Error(t('Ya existe una entrada .specify en {0}.', root));
    const statePath = path.join(folder, 'integration.json');
    let installed = [];
    if (await existingEntry(statePath)) {
      const safe = await core.resolveEntry(root, ['.specify', 'integration.json']);
      if (path.relative(statePath, safe)) throw new Error(t('Ruta de archivo no válida.'));
      const state = JSON.parse(await fs.readFile(safe, 'utf8'));
      installed = state.installed_integrations || [state.integration || state.default_integration];
    } else {
      const options = path.join(folder, 'init-options.json');
      if (await existingEntry(options)) {
        const safe = await core.resolveEntry(root, ['.specify', 'init-options.json']);
        if (path.relative(options, safe)) throw new Error(t('Ruta de archivo no válida.'));
        const state = JSON.parse(await fs.readFile(safe, 'utf8'));
        installed = [state.integration || state.ai];
      }
    }
    for (const agent of agents.filter(key => !installed.includes(key))) {
      if (!isCurrent()) return;
      const agentFolder = path.join(root, agent === 'codex' ? '.agents' : '.claude');
      const current = await existingEntry(agentFolder);
      if (current && !current.isDirectory()) throw new Error(t('Ruta de archivo no válida.'));
      await runSpecify(root, ['integration', 'install', agent]);
    }
  }

  async installSpecKit(root, agents, isCurrent) {
    const directories = [...agents.map(agent => agent === 'codex' ? '.agents' : '.claude'), '.specify'];
    const ensureAvailable = async () => {
      for (const name of directories) {
        if (await existingEntry(path.join(root, name))) throw new Error(t('Ya existe {0} en {1}.', name, root));
      }
    };
    await ensureAvailable();
    const staging = await fs.mkdtemp(path.join(root, '.speckit-init-'));
    const moved = [];
    try {
      await runSpecify(staging, ['init', '--here', '--non-interactive', '--integration', agents[0],
        '--script', 'py', '--ignore-agent-tools']);
      for (const agent of agents.slice(1)) await runSpecify(staging, ['integration', 'install', agent, '--script', 'py']);
      if (!isCurrent()) return;
      await ensureAvailable();
      for (const name of directories) {
        if (!(await existingEntry(path.join(staging, name)))?.isDirectory()) {
          throw new Error(t('Specify CLI no generó la configuración esperada.'));
        }
      }
      for (const name of directories) {
        await fs.rename(path.join(staging, name), path.join(root, name));
        moved.push(name);
      }
    } catch (error) {
      for (const name of moved.reverse()) await fs.rename(path.join(root, name), path.join(staging, name));
      throw error;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  async handle(message) {
    try {
      if (message?.type === 'ready') { this.publish(); return; }
      let result;
      if (message?.action === 'git') result = await this.git.handle(message);
      else if (message?.action === 'select') await this.manager.selectSession(message.sessionId);
      else if (message?.action === 'close') await this.manager.closeSession(message.sessionId);
      else if (message?.action === 'refreshFiles') this.refreshFiles();
      else if (message?.action === 'initializeSpecKit') result = await this.initializeSpecKit(message.sessionId, message.rootPath, message.command, message.integration);
      else if (message?.action === 'previewPlan') await this.previewPlan(message.entry);
      else if (message?.action === 'refreshVault') this.refreshVault();
      else if (message?.action === 'vaultCreate') result = await this.createVaultEntry(message.vaultRoot, message.selection);
      else if (message?.action === 'vaultStatus') result = await this.manager.vault.syncStatus(message.vaultRoot);
      else if (message?.action === 'vaultSync') {
        if (!message.vaultRoot || this.manager.vault.active?.root !== message.vaultRoot) throw new Error(t('La bóveda activa ha cambiado.'));
        result = await this.manager.vault.run('sync');
        if (result) await this.refreshVault();
      }
      else if (message?.action === 'vaultInsert') await this.manager.insertVaultDocument(message.sessionId, message.entry);
      else if (message?.action === 'vaultTrash') result = await this.trashVaultFile(message.entry);
      else if (message?.action === 'searchFiles') {
        const token = this.searchToken = {};
        const tree = this.manager.fileTree;
        const session = tree.activeSession();
        const query = typeof message.query === 'string' ? message.query.slice(0, 256) : '';
        result = session?.id === message.sessionId && session?.root === message.rootPath
          ? await tree.search(session, message.rootPath, query, () => this.searchToken !== token)
          : { results: [], partial: false };
      }
      else if (message?.action === 'list') {
        const entries = message.vaultRoot || message.parent?.vault
          ? await this.vaultChildren(message.parent?.rootPath || message.vaultRoot, message.parent, message.rememberFolder === true)
          : await this.manager.fileTree.getChildren(message.parent);
        result = await Promise.all(entries.map(async ({ uri, ...entry }) => ({ ...entry,
          iconUrl: await this.icons?.icon(this.view.webview, entry), expandedIconUrl: entry.directory ? await this.icons?.icon(this.view.webview, entry, true) : undefined })));
      } else if (message?.action === 'open') {
        if (message.entry?.vault) await this.openVault(message.entry, !!message.preview);
        else await this.manager.fileTree.open(message.entry, !!message.preview);
      }
      else return;
      this.view?.webview.postMessage({ type: 'sidebarReply', requestId: message.requestId, result });
    } catch (error) {
      const missingEntry = message?.entry?.vault && missingVaultPath(error);
      this.view?.webview.postMessage({ type: 'sidebarReply', requestId: message?.requestId, error: missingEntry ? undefined : error.message });
    }
  }
  dispose() { this.git?.dispose(); }
}
module.exports = { Sidebar };
