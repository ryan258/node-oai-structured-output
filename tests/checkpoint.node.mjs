import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScenarioManager } from '../functions/ScenarioManager.js';
import { savedItem, malformedItems } from './scenario-fixtures.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenario-checkpoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, 'state.json');
}
test('completed items survive restart and an interrupted generation is never auto-retried', (t) => {
  const stateFile = fixture(t);
  const first = new ScenarioManager({ stateFile });
  first.tryStartGeneration();
  first.addScenario({ scenario: { title: 'Synthetic', items: ['First'] }, items: [] });
  first.appendItem(0, savedItem({ item: 'First', eta: { eta: 'fixture' } }));
  const restored = new ScenarioManager({ stateFile });
  assert.equal(restored.isGenerating(), false);
  assert.equal(restored.getStatus().recoveredInterruptedGeneration, true);
  assert.equal(restored.getScenarios()[0].items[0].item, 'First');
  assert.match(restored.getStatus().error, /not retried automatically/);
  const detached = restored.getScenarios(); detached[0].items.length = 0;
  assert.equal(restored.getScenarios()[0].items.length, 1);
});
test('an external edit refuses replacement and retains disk and memory', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.addScenario({ scenario: { title: 'Original' }, items: [] });
  const external = fs.readFileSync(stateFile, 'utf8') + ' ';
  fs.writeFileSync(stateFile, external);
  assert.throws(() => manager.clearScenarios(), /another process/);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), external);
  assert.equal(manager.getScenarios()[0].scenario.title, 'Original');
});
test('malformed saved progress is preserved and cannot be silently overwritten', (t) => {
  const stateFile = fixture(t); fs.writeFileSync(stateFile, '{corrupt');
  const manager = new ScenarioManager({ stateFile });
  assert.equal(manager.getStatus().hasError, true);
  assert.throws(() => manager.tryStartGeneration(), /unreadable/);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), '{corrupt');
});
test('another writer lock refuses a save without changing either version', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.addScenario({ scenario: { title: 'Kept' }, items: [] });
  const original = fs.readFileSync(stateFile, 'utf8');
  fs.writeFileSync(`${stateFile}.lock`, 'other writer');
  assert.throws(() => manager.clearScenarios(), /EEXIST/);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), original);
  assert.equal(fs.readFileSync(`${stateFile}.lock`, 'utf8'), 'other writer');
  assert.equal(manager.getScenarios().length, 1);
});
test('finishing retains scenarios and a later process reads a completed snapshot', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.tryStartGeneration(); manager.addScenario({ scenario: { title: 'Saved' }, items: [] });
  manager.finishGeneration();
  const restored = new ScenarioManager({ stateFile });
  assert.equal(restored.getStatus().hasError, false);
  assert.equal(restored.getStatus().recoveredInterruptedGeneration, false);
  assert.equal(restored.getScenarios().length, 1);
});

test('an atomic publication failure preserves the previous file and completed items', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.addScenario({ scenario: { title: 'Kept' }, items: [] });
  const before = fs.readFileSync(stateFile, 'utf8');
  const rename = fs.renameSync;
  fs.renameSync = () => { throw new Error('synthetic disk failure'); };
  t.after(() => { fs.renameSync = rename; });
  assert.throws(() => manager.clearScenarios(), /synthetic disk failure/);
  assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
  assert.equal(manager.getScenarios()[0].scenario.title, 'Kept');
  assert.equal(manager.getStatus().hasError, true);
  assert.equal(fs.existsSync(`${stateFile}.lock`), false);
  assert.deepEqual(fs.readdirSync(path.dirname(stateFile)), ['state.json']);
  manager.finishGeneration(new Error('stopped'));
  assert.equal(manager.isGenerating(), false);
});

test('checkpoint export preserves partial failure and restart uncertainty without sharing state', (t) => {
  const stateFile = fixture(t); const first = new ScenarioManager({ stateFile });
  first.tryStartGeneration(); first.addScenario({ scenario: { title: 'Partial' }, items: [] });
  const recovered = new ScenarioManager({ stateFile });
  const snapshot = recovered.exportCheckpoint();
  assert.equal(snapshot.isGenerating, true);
  assert.match(snapshot.lastError, /not retried automatically/);
  snapshot.scenarios.length = 0;
  assert.equal(recovered.getScenarios().length, 1);
  recovered.finishGeneration(new Error('Synthetic later failure'));
  assert.equal(recovered.exportCheckpoint().lastError, 'Synthetic later failure');
});


test('invalid checkpoint mutations preserve the previous readable snapshot and remain retryable', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.addScenario({ scenario: { title: 'Kept' }, items: [] });
  const before = fs.readFileSync(stateFile, 'utf8');
  const invalidEntries = [null, {}, { scenario: [], items: [] },
    { scenario: { title: 3 }, items: [] }, { scenario: { title: 'Bad' }, items: {} }];
  for (const entry of invalidEntries) {
    assert.throws(() => manager.setScenarios([entry]), /Scenarios must contain/);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
    assert.equal(manager.getScenarios()[0].scenario.title, 'Kept');
    assert.equal(manager.getStatus().hasError, false);
  }
  manager.appendItem(0, savedItem({ item: 'Still writable' }));
  assert.equal(new ScenarioManager({ stateFile }).getScenarios()[0].items[0].item, 'Still writable');
});

test('explicitly finishing a recovered generation clears interruption in exports and status', (t) => {
  const stateFile = fixture(t); const first = new ScenarioManager({ stateFile });
  first.tryStartGeneration();
  first.addScenario({ scenario: { title: 'Recovered' }, items: [] });
  const recovered = new ScenarioManager({ stateFile });
  recovered.finishGeneration(new Error('Reviewed interrupted work'));
  assert.equal(recovered.exportCheckpoint().isGenerating, false);
  assert.equal(recovered.getStatus().recoveredInterruptedGeneration, false);
  assert.equal(recovered.exportCheckpoint().lastError, 'Reviewed interrupted work');
  assert.equal(new ScenarioManager({ stateFile }).exportCheckpoint().isGenerating, false);
});


test('malformed nested item mutations preserve the last valid checkpoint and memory', (t) => {
  const stateFile = fixture(t); const manager = new ScenarioManager({ stateFile });
  manager.addScenario({ scenario: { title: 'Kept' }, items: [savedItem()] });
  const before = fs.readFileSync(stateFile, 'utf8');
  const retained = manager.getScenarios();
  for (const item of malformedItems()) {
    assert.throws(() => manager.appendItem(0, item), /Scenarios must contain/);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), before);
    assert.deepEqual(manager.getScenarios(), retained);
    assert.equal(manager.getStatus().hasError, false);
  }
  manager.appendItem(0, savedItem({ item: 'Still writable', stakeholders: [],
    futureTimelines: { optimistic: 'Earlier', realistic: 'Expected', pessimistic: 'Later', wildcard: 'Synthetic wildcard' } }));
  const reloadedItems = new ScenarioManager({ stateFile }).getScenarios()[0].items;
  assert.equal(reloadedItems.length, 2);
  assert.deepEqual(reloadedItems[1].stakeholders, []);
  assert.equal(reloadedItems[1].futureTimelines.wildcard, 'Synthetic wildcard');
});

test('malformed nested saved items are reported without replacing or deleting their bytes', (t) => {
  const stateFile = fixture(t);
  for (const item of malformedItems()) {
    const raw = JSON.stringify({ schemaVersion: 1,
      scenarios: [{ scenario: { title: 'Synthetic invalid checkpoint' }, items: [savedItem(), item] }],
      isGenerating: false, lastError: null });
    fs.writeFileSync(stateFile, raw);
    const restored = new ScenarioManager({ stateFile });
    assert.equal(restored.getStatus().hasError, true);
    assert.throws(() => restored.clearScenarios(), /unreadable/);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), raw);
  }
});
