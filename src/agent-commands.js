'use strict';
const { t } = require('./i18n');
const { permissionMode } = require('./permissions');

function catalog(session, backend, workspace) {
  const local = session.provider === 'ollama';
  const items = [];
  function add(name, detail, kind = name, hint = '') {
    let candidate = name;
    if (local) {
      let suffix = 1;
      while (workspace.some(item => item.name === candidate)) {
        candidate = 'local:' + name + (suffix === 1 ? '' : suffix);
        suffix++;
      }
    }
    const origin = local || kind === 'help' ? t('Local') : session.provider;
    items.push({ name: candidate, kind, hint, required: /<[^>]+>/.test(hint),
      detail: origin + ' · ' + detail + (hint ? ' ' + hint : '') });
  }
  add('status', t('Estado del chat'));
  add('model', t('Cambiar modelo'));
  add('permissions', t('Cambiar permisos'));
  add('help', t('Comandos disponibles'));
  if (session.provider === 'codex' && !backend?.compactUnsupported) add('compact', t('Resumir contexto'));
  if (session.provider === 'claude') {
    const commands = Array.isArray(backend?.commands) ? backend.commands : [];
    const named = new Set(commands.map(x => typeof x === 'string' ? x : x?.name));
    for (const raw of commands) {
      const entry = typeof raw === 'string' ? { name: raw } : raw;
      const name = entry?.name;
      if (typeof raw === 'object' && !raw?.builtin) continue;
      if (typeof raw === 'string' && backend.skills?.has(name)) continue;
      if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_:-]*$/i.test(name) ||
          /^(clear|login|logout|exit|quit|config|settings|allowed-tools|add-dir|bypass-permissions)$/i.test(name) ||
          items.some(x => x.name === name) || backend.terminalCommands?.has(name)) continue;
      if (name === 'compact') add(name, t('Resumir contexto'));
      else {
        add(name, entry.description || 'Claude', 'claude', entry.argumentHint || '');
        for (const alias of entry.aliases || []) {
          if (!named.has(alias) && /^[a-z0-9][a-z0-9_:-]*$/i.test(alias) &&
              !items.some(x => x.name === alias) && !workspace.some(x => x.name === alias) &&
              !backend.terminalCommands?.has(alias) && !/^(login|logout|exit|clear|config|settings)$/i.test(alias)) {
            add(alias, '/' + name, 'claude', entry.argumentHint || '');
          }
        }
      }
    }
  }
  return items;
}

function resolveCommand(items, text) {
  const match = /^\/([\w:-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const item = match && items.find(x => x.name === match[1]);
  if (item) return { ...item, args: match[2] || '' };
}

async function adjust(ui, backend, session, action) {
  const model = action.kind === 'model';
  const choices = model ? await backend.models() :
    ['ask', 'read', 'auto', 'full', 'custom'].filter(value => permissionMode(value, session.provider) === value)
      .map(value => ({ label: value, value }));
  const current = model ? session.model : session.permission;
  const pick = await ui.showQuickPick(choices.map(x => ({ ...x, description:
    x.value === current ? t('Actual') : x.value === action.args ? t('Propuesto') : '' })),
    { title: action.detail + (action.args ? ' · ' + action.args : '') });
  if (!pick || !choices.some(x => x.value === pick.value)) return;
  const confirm = t('Confirmar cambio');
  if (await ui.showWarningMessage(action.detail + ' → ' + pick.label, { modal: true }, confirm) !== confirm) return;
  return { action: model ? 'model' : 'permission', value: pick.value };
}

async function execute(session, backend, action, items) {
  if (action.kind === 'help') return items.map(x => '/' + x.name + ' · ' + x.detail).join('\n');
  if (action.kind === 'status') {
    const details = [session.provider, session.resolvedClaudeModel || session.model, session.permission];
    if (session.provider === 'codex' && session.backendId && backend.status) details.push(await backend.status());
    return details.filter(Boolean).join(' · ');
  }
  if (action.kind === 'compact') {
    if (!session.backendId) throw new Error(t('Primero inicia una conversación.'));
    if (session.provider === 'codex') await backend.compact();
    else {
      backend.compacted = false;
      await backend.run('/compact' + (action.args ? ' ' + action.args : ''), [], []);
      if (!backend.compacted) throw new Error(t('El agente no confirmó el resumen.'));
    }
    return t('Contexto resumido.');
  }
  await backend.run('/' + action.name + (action.args ? ' ' + action.args : ''), [], []);
  return t('Comando completado.');
}
module.exports = { catalog, resolveCommand, adjust, execute };
