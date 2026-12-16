const { test } = require('node:test');
const assert = require('node:assert/strict');
const { adjust } = require('../src/agent-commands');
for (const kind of ['model', 'permissions']) {
  test(kind + ' requires explicit confirmation even with a typed value', async () => {
    const session = { provider: 'codex', permission: 'read', model: 'old' };
    const backend = { models: async () => [{ label:'new', value:'new' }] };
    const ui = { showQuickPick: items => items[0], showWarningMessage: () => undefined };
    const action = { kind, detail:kind, args:'new' };
    assert.equal(await adjust(ui, backend, session, action), undefined);
    ui.showWarningMessage = (msg, opts, ok) => opts.modal && ok;
    const change = await adjust(ui, backend, session, action);
    assert.equal(change.value, kind === 'model' ? 'new' : 'ask');
    assert.equal(session.permission, 'read');
    assert.equal(session.model, 'old');
  });
}
