'use strict';
const { t } = require('./i18n');

const MODEL_IDS = ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

function claudeModelName(id) {
  if (typeof id !== 'string' || id.length > 128) return undefined;
  const match = /^(?:[a-z0-9.-]+\.anthropic\.|anthropic\.)?claude-(?:([0-9]+)-([a-z]+)|([a-z]+)-([0-9]+)(?:-([0-9]{1,2}))?)(?:-[0-9]{8})?(?:-v[0-9]+:[0-9]+)?(?:\[1m\])?$/iu.exec(id);
  if (!match) return undefined;
  const [, oldVersion, oldFamily, family = oldFamily, major = oldVersion, minor] = match;
  const version = minor === undefined ? major : major + '.' + minor;
  return 'Claude ' + family[0].toUpperCase() + family.slice(1) + ' ' + version;
}

function claudeModels(session) {
  const selected = session.model || '';
  const confirmed = claudeModelName(session.resolvedClaudeModel);
  const models = [
    { value: '', label: !selected && confirmed ? confirmed : t('Claude (automático)'), isDefault: true },
    ...MODEL_IDS.map(value => ({ value, label: value === selected && confirmed ? confirmed : claudeModelName(value) }))
  ];
  if (selected && !MODEL_IDS.includes(selected)) {
    models.push({ value: selected, label: confirmed || claudeModelName(selected) || selected });
  }
  return models;
}

module.exports = { claudeModelName, claudeModels };
