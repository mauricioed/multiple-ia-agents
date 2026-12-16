const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ClaudeApiBackend } = require('../src/claude-api');
test('only verified Claude initialization can advertise commands', async () => {
  const agent = new ClaudeApiBackend({}, { apiKey: async () => undefined }, () => {});
  await assert.rejects(agent.run('/compact'));
  agent.message({type:'system',subtype:'init',slash_commands:['compact']});
  assert.equal(agent.commands, undefined);
  agent.message({type:'system',subtype:'init',apiKeySource:'ANTHROPIC_API_KEY',slash_commands:['compact']});
  assert.deepEqual(agent.commands, ['compact']);
});
