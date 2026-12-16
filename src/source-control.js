'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { t } = require('./i18n');

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function changes(repo) {
  const state = repo.state;
  const rows = [];
  const seen = new Set();
  for (const [group, list] of [['conflict', state.mergeChanges], ['index', state.indexChanges],
    ['work', [...state.workingTreeChanges, ...state.untrackedChanges]]]) {
    for (const change of list) {
      const file = change.uri.fsPath;
      if (!inside(repo.rootUri.fsPath, file) || !inside(repo.rootUri.fsPath, change.originalUri.fsPath)) continue;
      const name = path.relative(repo.rootUri.fsPath, file);
      if (seen.has(group + ':' + name)) continue;
      seen.add(group + ':' + name);
      const code = group === 'conflict' ? '!' : ['M','A','D','R','C','M','D','U','I','A','R','T'][change.status] || 'M';
      rows.push({ group, name, code, change, id: rows.length });
    }
  }
  return rows;
}

function signature(repo, rows) {
  const { HEAD, remotes } = repo.state;
  return JSON.stringify([HEAD?.commit, HEAD?.name, HEAD?.upstream, remotes,
    rows.map(x => [x.group, x.name, x.code, x.change.originalUri.fsPath])]);
}

// Explicit choices survive sidebar recreation, but expire with the chat session.
const projects = new WeakMap();

class SourceControl {
  constructor(vscode, manager, notify) {
    this.vscode = vscode;
    this.manager = manager;
    this.notify = notify;
    this.epoch = 0;
    this.contexts = new Map();
  }
  dispose() {
    this.epoch++;
    this.current = undefined;
    for (const ctx of this.contexts.values()) ctx.watch.dispose();
    this.contexts.clear();
    clearTimeout(this.timer);
  }
  active() {
    return this.manager.sessions.find(x => x.id === this.manager.activeId && !x.closed);
  }
  async choose(chat, request) {
    const v = this.vscode;
    const list = projects.get(chat) || [];
    if (request.op === 'open') {
      const picked = await v.window.showOpenDialog({ canSelectFiles:false, canSelectFolders:true,
        canSelectMany:true, openLabel:t('Abrir repositorio') });
      if (!picked?.length) return false;
      const extension = await v.extensions.getExtension('vscode.git')?.activate();
      if (!extension?.enabled) throw new Error(t('Activa Git en VS Code.'));
      const git = extension.getAPI(1);
      const additions = [];
      const skipped = [];
      for (const uri of picked) {
        try {
          const root = uri.scheme === 'file' && await git.getRepositoryRoot(uri);
          if (!root) { skipped.push(uri.fsPath); continue; }
          const folder = await fs.realpath(root.fsPath);
          if (!additions.some(x => !path.relative(x.folder, folder))) {
            additions.push(list.find(x => !path.relative(x.folder, folder)) || { id:randomUUID(), folder });
          }
        } catch { skipped.push(uri.fsPath); }
      }
      if (!additions.length) throw new Error(t('Selecciona una carpeta de un repositorio Git.'));
      if (this.active() !== chat || !v.workspace.isTrusted) return false;
      projects.set(chat, [...additions, ...list.filter(x => !additions.includes(x))]);
      if (skipped.length) void v.window.showWarningMessage(t('No se pudo abrir el repositorio.') + '\n' + skipped.join('\n'));
    } else {
      const item = list.find(x => x.id === request.project);
      if (!item) return false;
      const rest = list.filter(x => x !== item);
      projects.set(chat, request.op === 'close' ? rest : [item, ...rest]);
    }
    this.dispose();
    return true;
  }
  async load(id, refresh, pinned) {
    this.dispose();
    const epoch = this.epoch;
    const chat = this.active();
    const v = this.vscode;
    if (!chat || chat.id !== id) return { notice: t('Selecciona un chat.') };
    if (!v.workspace.isTrusted) return { notice: t('Git requiere un espacio de trabajo de confianza.') };
    const list = projects.get(chat) || [];
    if (!list.length) return { notice:t('Sin repositorios abiertos.') };
    const extension = v.extensions.getExtension('vscode.git');
    if (!extension) return { notice: t('Activa Git en VS Code.') };
    const extensionApi = await extension.activate();
    if (!extensionApi.enabled) return { notice: t('Activa Git en VS Code.') };
    const git = extensionApi.getAPI(1);
    const graphId = list.find(p => p.id === pinned)?.id || list[0].id;
    const entries = await Promise.all(list.map(async selected => {
      let state;
      try {
        state = await this.readProject(chat, git, selected, epoch, refresh === true || refresh === selected.id, selected.id === graphId);
      } catch { state = { notice:t('No se pudo abrir el repositorio.') }; }
      return { ...state, ...selected, name:path.basename(selected.folder) || selected.folder };
    }));
    if (epoch !== this.epoch || chat !== this.active() || !v.workspace.isTrusted) return {};
    return { ...entries[0], projects:entries, graphId };
  }
  async readProject(chat, git, selected, epoch, refresh, withHistory) {
    const v = this.vscode;
    const root = await git.getRepositoryRoot(v.Uri.file(selected.folder));
    if (!root || path.relative(selected.folder, await fs.realpath(root.fsPath))) return { notice:t('No se pudo abrir el repositorio.') };
    const repo = git.repositories.find(x => path.relative(root.fsPath, x.rootUri.fsPath) === '') || await git.openRepository(root);
    if (!repo || repo.rootUri.scheme !== 'file') return { notice: t('No se pudo abrir el repositorio.') };
    const folder = await fs.realpath(repo.rootUri.fsPath);
    if (path.relative(selected.folder, folder)) return { notice: t('No se pudo abrir el repositorio.') };
    if (refresh || !repo.state.HEAD) await repo.status();
    if (epoch !== this.epoch || chat !== this.active()) return {};
    const head = repo.state.HEAD;
    const rows = changes(repo);
    const key = signature(repo, rows);
    let history = [], logError = false;
    if (withHistory && head?.commit) {
      try {
        const log = await repo.log({ maxEntries: 30 });
        history = log.map(c => ({ hash: c.hash, parents: c.parents, subject: c.message.split(/\r?\n/)[0].slice(0, 250),
          author: c.authorName, date: c.authorDate?.getTime() }));
      } catch { logError = true; }
    }
    const blocked = await this.isVault(folder);
    if (epoch !== this.epoch || chat !== this.active()) return {};
    const token = randomUUID();
    const ctx = { repo, git, chat, folder, token, key, rows, project:selected.id };
    if (projects.get(chat)?.[0] === selected) this.current = ctx;
    this.contexts.set(token, ctx);
    ctx.watch = repo.state.onDidChange(() => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => { if (!this.busy && this.contexts.has(token)) this.notify(); }, 200);
    });
    if (signature(repo, changes(repo)) !== key) this.notify();
    return { token, root: repo.rootUri.fsPath, name: path.basename(folder), branch: head?.name || head?.commit?.slice(0,8) || 'HEAD',
      upstream: head?.upstream && head.name ? head.upstream.remote + '/' + head.upstream.name : '',
      ahead: head?.ahead, behind: head?.behind, blocked, history, logError,
      rows: rows.map(({ change, ...row }) => row) };
  }
  async isVault(folder) {
    const vault = this.manager.vault?.active?.root;
    if (!vault) return false;
    const real = await fs.realpath(vault).catch(() => path.resolve(vault));
    return inside(folder, real) || inside(real, folder);
  }
  validate(ctx) {
    if (!ctx || this.contexts.get(ctx.token) !== ctx || this.active() !== ctx.chat || !this.vscode.workspace.isTrusted ||
        ctx.key !== signature(ctx.repo, changes(ctx.repo))) throw new Error(t('El repositorio cambió. Actualiza el panel.'));
  }
  async handle(request) {
    if (this.busy) throw new Error(t('Hay una operación Git en curso.'));
    if (request.op === 'load') {
      const chat = this.active();
      let result;
      try { result = await this.load(request.chatId, request.refresh, request.pinned); }
      catch { result = { notice: t('No se pudo abrir el repositorio.') }; }
      if (chat && chat.id === request.chatId && chat === this.active() && this.vscode.workspace.isTrusted) {
        result.projects ??= (projects.get(chat) || []).map(({id,folder}) => ({id,folder,name:path.basename(folder) || folder}));
      }
      return result;
    }
    if (['open','select','close'].includes(request.op)) {
      const chat = this.active();
      if (!chat || chat.id !== request.chatId || !this.vscode.workspace.isTrusted) return false;
      this.busy = true;
      try { return await this.choose(chat, request); }
      finally { this.busy = false; }
    }
    const ctx = this.contexts.get(request.token);
    if (request.project && ctx?.project !== request.project) throw new Error(t('El repositorio cambió. Actualiza el panel.'));
    this.validate(ctx);
    if (ctx.token !== request.token || ctx.chat.id !== request.chatId) throw new Error(t('El repositorio cambió. Actualiza el panel.'));
    this.busy = true;
    try {
      return await this.run(ctx, request);
    } finally { this.busy = false; this.notify(); }
  }
  async run(ctx, { op, id, message }) {
    const { repo, rows, folder } = ctx;
    const v = this.vscode;
    const row = Number.isInteger(id) && rows[id];
    if (op === 'diff' && row) { await this.diff(ctx, row); return true; }
    if (await this.isVault(folder)) throw new Error(t('Gestiona esta carpeta desde GitHub Markdown Vault.'));
    await repo.status();
    this.validate(ctx);
    const head = repo.state.HEAD;
    if (op === 'analysis') {
      const project = projects.get(ctx.chat)?.find(item => item.id === ctx.project);
      const branch = head?.name;
      const vault = this.manager.vault?.active?.root;
      const revision = head?.commit;
      const isCurrent = () => !!project && this.active() === ctx.chat && v.workspace.isTrusted &&
        projects.get(ctx.chat)?.includes(project) && repo.state.HEAD?.name === branch && repo.state.HEAD?.commit === revision &&
        this.manager.vault?.active?.root === vault;
      const { showChangesAnalysis } = require('./spec-kit-plan');
      showChangesAnalysis(folder, isCurrent, async () => {
        await repo.status();
        this.notify();
      });
      return true;
    }
    const remoteSignature = JSON.stringify(repo.state.remotes);
    const conflicts = repo.state.mergeChanges.length > 0;
    try {
      if (op === 'checkout' && !conflicts) {
        const branches = (await repo.getRefs({})).filter(ref => ref.type === 0 && ref.name && ref.name !== head?.name);
        const choice = await v.window.showQuickPick(branches.map(ref => ({ label:ref.name })), {
          title:t('Cambiar de rama') + ' · ' + folder, placeHolder:head?.name
        });
        if (!choice || !branches.some(ref => ref.name === choice.label) || await this.isVault(folder)) return false;
        this.validate(ctx);
        await repo.checkout(choice.label);
      } else if (op === 'stage' && row?.group === 'work') await repo.add([row.change.uri.fsPath]);
      else if (op === 'unstage' && row?.group === 'index') {
        const paths = [...new Set([row.change.originalUri.fsPath, row.change.uri.fsPath])];
        await repo.revert(paths);
      } else if (op === 'commit' && !conflicts && repo.state.indexChanges.length && typeof message === 'string' && message.trim()) {
        await repo.commit(message.trim(), { all: false, postCommitCommand: null, useEditor: false });
      } else if (['pull', 'push', 'sync'].includes(op) && head?.name && head.upstream && !conflicts) {
        const label = { pull: 'Pull', push: 'Push', sync: t('Sincronizar') }[op];
        const target = head.upstream.remote + '/' + head.upstream.name;
        const answer = await v.window.showWarningMessage(label + ' · ' + folder + '\n' + head.name + ' ↔ ' + target,
          { modal: true, detail: op === 'sync' ? t('Primero se descargan los cambios y después se envían los commits locales.') : '' }, label);
        if (answer !== label) return false;
        if (await this.isVault(folder)) return false;
        this.validate(ctx);
        if (op !== 'push') await repo.pull();
        if (op !== 'pull') {
          if (await this.isVault(folder)) return false;
          const now = repo.state.HEAD;
          if (ctx !== this.contexts.get(ctx.token) || this.active() !== ctx.chat || !v.workspace.isTrusted || repo.state.mergeChanges.length ||
              JSON.stringify(repo.state.remotes) !== remoteSignature || now?.name !== head.name || now.upstream?.remote !== head.upstream.remote || now.upstream?.name !== head.upstream.name) return false;
          await repo.push(head.upstream.remote, head.name + ':' + head.upstream.name);
        }
      } else return false;
      return true;
    } catch { throw new Error(t('No se completó la operación. Consulta la salida de Git en VS Code.')); }
  }
  async diff({ repo, git }, row) {
    const { change, code, group } = row;
    const { commands } = this.vscode;
    if (group === 'conflict') return commands.executeCommand('vscode.open', change.uri);
    const index = group === 'index';
    const staged = repo.state.indexChanges.some(x => x.uri.fsPath === change.uri.fsPath);
    const left = git.toGitUri(!index && staged ? change.uri : change.originalUri, index || !staged ? 'HEAD' : '');
    const right = index ? git.toGitUri(change.uri, '') : change.uri;
    const empty = this.vscode.Uri.from({ scheme: 'multiple-ia-empty', path: '/' + path.basename(row.name) });
    return commands.executeCommand('vscode.diff', ['A','U'].includes(code) ? empty : left,
      code === 'D' ? empty : right, row.name + (index ? ' · Index' : ' · Git'));
  }
}
module.exports = { SourceControl, changes };
