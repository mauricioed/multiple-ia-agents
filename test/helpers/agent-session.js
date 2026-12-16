'use strict';
function delayedStatus() {
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  let start;
  const started = new Promise(resolve => { start = resolve; });
  return { started, complete, status() { start(); return pending; } };
}
module.exports = { delayedStatus };
