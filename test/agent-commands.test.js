'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { catalog, resolveCommand } = require('../src/agent-commands');
const expected = require('./fixtures/agent-capabilities.json');
for (const [provider, names] of Object.entries(expected)) {
  test(provider + ' initial controls require no inference', () => {
    const commands = catalog({ provider }, {}, []);
    assert.deepEqual(commands.map(x => x.name).sort(), [...names].sort());
    assert.equal(resolveCommand(commands, '/tmp/file'), undefined);
  });
}
test('local control yields to a workspace skill and native control takes precedence', () => {
  const local = [{ name: 'status' }, { name: 'local:status' }];
  const a = catalog({ provider: 'ollama' }, {}, local);
  assert.equal(resolveCommand(a, '/status'), undefined);
  assert.equal(resolveCommand(a, '/local:status2').kind, 'status');
  assert.equal(resolveCommand(catalog({ provider: 'codex' }, {}, local), '/status').kind, 'status');
});
test('Claude catalog excludes terminal actions and protects adjustments', () => {
  const a = catalog({ provider: 'claude' }, { commands: [{name:'compact',builtin:true}, {name:'review',builtin:true,argumentHint:'<file>'}, {name:'local-skill'}, {name:'login'}, {name:'model'}] }, []);
  assert.equal(resolveCommand(a, '/login'), undefined);
  assert.equal(resolveCommand(a, '/local-skill'), undefined);
  assert.equal(resolveCommand(a, '/compact').kind, 'compact');
  assert.equal(resolveCommand(a, '/review').required, true);
  assert.equal(resolveCommand(a, '/model abc').kind, 'model');
});

const { CodexBackend } = require('../src/backends');
test('compact waits for the matching thread, turn and completed compaction item', async () => {
  const agent = new CodexBackend({backendId:'one'});
  agent.loaded = true;
  agent.rpc = { request: async method => { assert.equal(method, 'thread/compact/start'); return {}; } };
  const emit = (method, id, threadId = 'one') => agent.message({method, params: {
    threadId, turn: { id, status: 'completed' }, turnId: id, item: {type:'contextCompaction'}
  }});
  const done = agent.compact();
  await new Promise(resolve => setImmediate(resolve));
  emit('turn/started', 'a');
  emit('turn/completed', 'a', 'other');
  emit('turn/completed', 'b');
  assert.equal(agent.compacting, true);
  emit('item/completed', 'a');
  emit('turn/completed', 'a');
  await done;
  assert.equal(agent.finish, undefined);
  const failed = agent.compact();
  await new Promise(resolve => setImmediate(resolve));
  emit('turn/started', 'c');
  emit('turn/completed', 'c');
  await assert.rejects(failed);
});
test('unavailable compact is removed after rejection', async () => {
  const agent = new CodexBackend({backendId:'one'});
  agent.loaded = true;
  agent.rpc = { request: async () => { throw new Error('Method not found'); } };
  await assert.rejects(agent.compact());
  assert.equal(resolveCommand(catalog({provider:'codex'}, agent, []), '/compact'), undefined);
});

test('Claude compact needs confirmation and retains the original thread', async () => {
  const { execute } = require('../src/agent-commands');
  const session = {provider:'claude',backendId:'saved'};
  const action = {kind:'compact', name:'compact'};
  const backend = {run:async () => {}};
  await assert.rejects(execute(session, backend, action, []));
  backend.run = async text => { assert.equal(text, '/compact'); backend.compacted = true; };
  await execute(session,backend,action,[]);
  assert.equal(session.backendId,'saved');
});
