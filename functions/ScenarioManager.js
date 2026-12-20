import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const copy = (value) => JSON.parse(JSON.stringify(value));
const digest = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const recordOfStrings = (value, fields) => value && typeof value === 'object'
  && !Array.isArray(value) && fields.every((field) => typeof value[field] === 'string');
const validItem = (item) => recordOfStrings(item, ['item'])
  && recordOfStrings(item.eta, ['eta'])
  && recordOfStrings(item.analogy, ['event', 'similarity', 'lesson'])
  && recordOfStrings(item.innovation, ['idea', 'potential', 'challenges'])
  && recordOfStrings(item.futureTimelines, ['optimistic', 'realistic', 'pessimistic'])
  && (!('wildcard' in item.futureTimelines) || typeof item.futureTimelines.wildcard === 'string')
  && Array.isArray(item.stakeholders)
  && item.stakeholders.every((stakeholder) => recordOfStrings(stakeholder, ['name', 'role', 'description']));
const validScenarios = (value) => Array.isArray(value) && value.every((entry) =>
  entry && typeof entry === 'object' && !Array.isArray(entry)
  && entry.scenario && typeof entry.scenario === 'object' && !Array.isArray(entry.scenario)
  && typeof entry.scenario.title === 'string' && Array.isArray(entry.items)
  && entry.items.every(validItem));

/** Single-process generation state, optionally checkpointed after every mutation. */
export class ScenarioManager {
  constructor({ stateFile = null } = {}) {
    this._stateFile = stateFile;
    this._storedHash = null;
    this._scenarios = [];
    this._isGenerating = false;
    this._lastError = null;
    this._storageError = null;
    this._interrupted = false;
    if (stateFile && fs.existsSync(stateFile)) {
      const raw = fs.readFileSync(stateFile, 'utf8');
      this._storedHash = digest(raw);
      try {
        const saved = JSON.parse(raw);
        if (saved.schemaVersion !== 1 || !validScenarios(saved.scenarios)
            || typeof saved.isGenerating !== 'boolean'
            || !(saved.lastError === null || typeof saved.lastError === 'string')) {
          throw new Error('Unsupported state');
        }
        this._scenarios = saved.scenarios;
        this._interrupted = saved.isGenerating;
        this._lastError = saved.isGenerating
          ? new Error('The previous generation stopped. Saved items were recovered; in-flight requests are unverified and are not retried automatically.')
          : saved.lastError ? new Error(saved.lastError) : null;
      } catch {
        this._storageError = 'Saved progress is unreadable or uses an unsupported format. Keep the file and restore a verified copy or choose a different state file.';
      }
    }
  }

  _commit(scenarios, isGenerating, lastError) {
    if (this._storageError) throw new Error(this._storageError);
    const next = copy(scenarios);
    if (!Array.isArray(next)) throw new TypeError('Scenarios must be an array.');
    if (!validScenarios(next)) throw new TypeError('Scenarios must contain a titled scenario object and an array of valid completed items.');
    if (this._stateFile) {
      const directory = path.dirname(this._stateFile);
      fs.mkdirSync(directory, { recursive: true });
      const lock = `${this._stateFile}.lock`;
      let lockHandle;
      let temporary;
      try {
        lockHandle = fs.openSync(lock, 'wx', 0o600);
        const existing = fs.existsSync(this._stateFile) ? digest(fs.readFileSync(this._stateFile)) : null;
        if (existing !== this._storedHash) throw new Error('Saved progress changed in another process. Reopen it before generating again.');
        const raw = JSON.stringify({ schemaVersion: 1, scenarios: next, isGenerating,
          lastError: lastError?.message || null }, null, 2) + '\n';
        temporary = path.join(directory, `.scenario-${crypto.randomUUID()}.tmp`);
        const handle = fs.openSync(temporary, 'wx', 0o600);
        try { fs.writeFileSync(handle, raw); fs.fsyncSync(handle); }
        finally { fs.closeSync(handle); }
        fs.renameSync(temporary, this._stateFile);
        temporary = null;
        this._storedHash = digest(raw);
      } catch (error) {
        this._storageError = 'Progress could not be saved. Keep the current checkpoint and reopen it after resolving the storage error: ' + error.message;
        throw error;
      } finally {
        if (temporary && fs.existsSync(temporary)) fs.unlinkSync(temporary);
        if (lockHandle !== undefined) {
          fs.closeSync(lockHandle);
          fs.unlinkSync(lock);
        }
      }
    }
    this._scenarios = next;
    this._isGenerating = isGenerating;
    this._lastError = lastError;
  }

  getScenarios() { return copy(this._scenarios); }
  exportCheckpoint() {
    return { schemaVersion: 1, scenarios: this.getScenarios(),
      isGenerating: this._isGenerating || this._interrupted,
      lastError: this._storageError || this._lastError?.message || null };
  }
  setScenarios(scenarios) { this._commit(scenarios, this._isGenerating, this._lastError); }
  addScenario(scenario) { this.setScenarios([...this._scenarios, scenario]); }
  appendItem(index, item) {
    if (!Number.isInteger(index) || index < 0 || index >= this._scenarios.length) {
      throw new RangeError('Scenario index is out of range.');
    }
    const next = this.getScenarios();
    next[index].items.push(item);
    this.setScenarios(next);
  }
  clearScenarios() { this.setScenarios([]); }
  isGenerating() { return this._isGenerating; }
  tryStartGeneration() {
    if (this._isGenerating) return false;
    this._commit(this._scenarios, true, null);
    this._interrupted = false;
    return true;
  }
  finishGeneration(error = null) {
    if (this._storageError) { this._isGenerating = false; this._lastError = error; return; }
    this._commit(this._scenarios, false, error);
    this._interrupted = false;
  }
  getLastError() { return this._lastError; }
  getStatus() {
    return { isGenerating: this._isGenerating, scenarioCount: this._scenarios.length,
      hasError: Boolean(this._storageError || this._lastError),
      error: this._storageError || this._lastError?.message || null,
      recoveredInterruptedGeneration: this._interrupted,
      checkpointEnabled: Boolean(this._stateFile) };
  }
}
