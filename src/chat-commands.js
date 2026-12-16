'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { t } = require('./i18n');

const commandName = /^[a-z0-9][a-z0-9_:-]*$/i;
const sources = [
  { directory: '.claude/commands', skills: false },
  { directory: '.agents/skills', skills: true },
  { directory: '.claude/skills', skills: true }
];

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function entries(root, directory) {
  try {
    const real = await fs.realpath(directory);
    if (!isInside(root, real)) return [];
    return await fs.readdir(real, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

async function chatCommands(folder, clear) {
  const root = await fs.realpath(folder);
  const commands = new Map();
  if (clear) commands.set('clear', { name: 'clear', detail: t('Iniciar una conversación nueva') });

  async function collect(directory, skills, namespace = '') {
    for (const entry of await entries(root, directory)) {
      const file = path.join(directory, entry.name);
      if (!skills && entry.isDirectory()) {
        await collect(file, false, namespace + entry.name + ':');
        continue;
      }
      if (skills ? !entry.isDirectory() : !entry.isFile() || !entry.name.endsWith('.md')) continue;
      const name = namespace + (skills ? entry.name : entry.name.slice(0, -3));
      const definition = skills ? path.join(file, 'SKILL.md') : file;
      if (!commandName.test(name) || commands.has(name)) continue;
      try {
        const real = await fs.realpath(definition);
        if (!isInside(root, real) || !(await fs.stat(real)).isFile()) continue;
        commands.set(name, { name, definition, detail: path.relative(root, definition).split(path.sep).join('/') });
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
    }
  }

  for (const { directory, skills } of sources) await collect(path.join(root, directory), skills);
  return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function commandPrompt(folder, text, required) {
  const invocation = /^\/([a-z0-9][a-z0-9_:-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!invocation) return undefined;
  const [, name, args = ''] = invocation;
  const command = (await chatCommands(folder, false)).find(item => item.name === name);
  if (!command || (typeof required === 'string' && required !== command.definition)) {
    if (required) throw new Error(t('El comando ya no está disponible.'));
    return undefined;
  }
  const root = await fs.realpath(folder);
  const definition = await fs.realpath(command.definition);
  if (!isInside(root, definition)) throw new Error(t('El comando ya no está disponible.'));
  const stat = await fs.stat(definition);
  if (!stat.isFile() || stat.size > 256000) throw new Error(t('No se pudo cargar la definición del comando.'));
  const markdown = await fs.readFile(definition, 'utf8');
  const body = markdown.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
  if (!body) throw new Error(t('No se pudo cargar la definición del comando.'));
  const instructions = body.replace(/\$ARGUMENTS\b/g, () => args);

  return [
    'Execute the workspace command /' + name + ' using the instructions below.',
    'Definition: ' + command.detail,
    ...(args ? ['User arguments:\n' + args] : []),
    instructions
  ].join('\n\n');
}

module.exports = { chatCommands, commandPrompt };
