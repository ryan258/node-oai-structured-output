import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { savedItem, malformedItems } from './scenario-fixtures.mjs';

function dashboard(fetch) {
  const script = fs.readFileSync(new URL('../public/dashboard.js', import.meta.url), 'utf8');
  let options;
  const context = vm.createContext({ fetch, console: { error() {} },
    Vue: { createApp(value) { options = value; return { mount() {} }; } } });
  vm.runInContext(script, context);
  const state = options.data();
  for (const [name, method] of Object.entries(options.methods)) state[name] = method.bind(state);
  return { state, options };
}
test('dashboard reads retained items and interruption status without triggering generation', async () => {
  const calls = [];
  const { state } = dashboard(async (url) => {
    calls.push(url);
    return { ok: true, async json() { return url === '/api/scenarios'
      ? [{ scenario: { title: 'Recovered' }, items: [savedItem({ item: 'Completed' })] }]
      : { isGenerating: false, hasError: true, error: 'Interrupted; saved items recovered' }; } };
  });
  await state.loadData();
  assert.deepEqual(calls, ['/api/scenarios', '/api/status']);
  assert.equal(state.scenarios[0].items[0].item, 'Completed');
  assert.equal(state.status.hasError, true);
  assert.match(state.status.error, /Interrupted/);
  assert.equal(state.loading, false);
});
test('dashboard retains loaded items when status fails and does not imply completion', async () => {
  const { state } = dashboard(async (url) => ({ ok: url === '/api/scenarios',
    async json() { return [{ scenario: { title: 'Partial' }, items: [] }]; } }));
  await state.loadData();
  assert.equal(state.scenarios.length, 1);
  assert.equal(state.status, null);
  assert.match(state.error, /status is unavailable/);
  assert.equal(state.loading, false);
});
test('dashboard treats non-2xx scenario responses as failed reads', async () => {
  const { state } = dashboard(async () => ({ ok: false }));
  await state.loadData();
  assert.match(state.error, /Failed to load saved scenarios/);
  assert.equal(state.loading, false);
  assert.equal(state.status, null);
});


test('dashboard rejects malformed scenario entries while retaining previously loaded progress', async () => {
  let malformed = false;
  const { state } = dashboard(async (url) => ({ ok: true,
    async json() { return url === '/api/scenarios'
      ? malformed ? [null] : [{ scenario: { title: 'Kept' }, items: [] }]
      : { isGenerating: false, hasError: false }; } }));
  await state.loadData();
  malformed = true;
  await state.loadData();
  assert.equal(state.scenarios[0].scenario.title, 'Kept');
  assert.match(state.error, /Failed to load saved scenarios/);
  assert.equal(state.status, null);
  assert.equal(state.loading, false);
});


test('dashboard rejects malformed nested items before replacing completed progress', async () => {
  let nextItems = [savedItem({ item: 'Kept completed step' })];
  const calls = [];
  const { state } = dashboard(async (url) => {
    calls.push(url);
    return { ok: true, async json() { return url === '/api/scenarios'
      ? [{ scenario: { title: 'Retained scenario' }, items: nextItems }]
      : { isGenerating: false, hasError: false }; } };
  });
  await state.loadData();
  for (const item of malformedItems()) {
    nextItems = [item];
    await state.loadData();
    assert.equal(state.scenarios[0].items[0].item, 'Kept completed step');
    assert.match(state.error, /Failed to load saved scenarios/);
    assert.equal(state.status, null);
    assert.equal(state.loading, false);
  }
  assert.equal(calls.filter((url) => url === '/api/status').length, 1);
  assert.ok(calls.every((url) => url === '/api/status' || url === '/api/scenarios'));
});
