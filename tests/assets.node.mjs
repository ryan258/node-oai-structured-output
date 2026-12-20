import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { memoryRequest } from './memory-request.mjs';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const originalCwd = process.cwd();
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-assets-'));
process.chdir(cwd); // Import the actual app without reading a project .env file.
process.env.NODE_ENV = 'test';
process.env.OPENAI_API_KEY = 'fixture-not-a-credential';
process.env.PORT = '4000';
delete process.env.OPENROUTER_API_KEY;
delete process.env.SCENARIO_STATE_FILE;
delete process.env.CORS_ORIGIN;
const { app, server } = await import('../index.js');
test.after(() => { process.chdir(originalCwd); fs.rmSync(cwd, { recursive: true, force: true }); });

test('actual root resolves its dashboard independently of launch directory', async () => {
  assert.equal(server, undefined);
  const result = await memoryRequest(app, '/');
  assert.equal(result.status, 200);
  assert.equal(result.body, fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8'));
});

test('only exact public assets are served with their verified bytes and original policy', async () => {
  const root = await memoryRequest(app, '/');
  const names = ['dashboard.js', 'vendor/vue-3.5.44.global.prod.js', 'vendor/tailwind-2.2.19.min.css',
    'vendor/vue-3.5.44.LICENSE.txt', 'vendor/tailwind-2.2.19.LICENSE.txt'];
  const provenance = JSON.parse(fs.readFileSync(path.join(projectRoot, 'public/vendor/provenance.json')));
  for (const name of names) {
    const result = await memoryRequest(app, '/assets/' + name);
    assert.equal(result.status, 200, name);
    const expected = fs.readFileSync(path.join(projectRoot, 'public', name));
    assert.equal(result.body, expected.toString('utf8'));
    assert.equal(result.headers['content-security-policy'], root.headers['content-security-policy']);
    assert.equal(result.headers['access-control-allow-origin'], root.headers['access-control-allow-origin']);
    if (name.startsWith('vendor/')) {
      assert.equal(crypto.createHash('sha256').update(expected).digest('hex'),
        provenance.assets.find((entry) => entry.file === name.slice('vendor/'.length)).sha256);
    }
  }
});

test('asset routing cannot expose repository source, configuration, private paths or directories', async () => {
  for (const url of ['/assets/', '/assets/index.js', '/assets/../index.js', '/assets/%2e%2e/index.js',
    '/assets/package.json', '/assets/.env', '/assets/.git/config', '/assets/.local/scenario-state.json',
    '/assets/functions/openaiClient.js', '/assets/vendor/provenance.json']) {
    assert.equal((await memoryRequest(app, url)).status, 404, url);
  }
});

test('actual script and origin policy remains strict and unchanged', async () => {
  const result = await memoryRequest(app, '/');
  const directives = result.headers['content-security-policy'].split(';');
  assert.equal(directives.find((entry) => entry.startsWith('script-src ')), "script-src 'self'");
  assert.equal(directives.find((entry) => entry.startsWith('script-src-attr ')), "script-src-attr 'none'");
  assert.ok(directives.includes('upgrade-insecure-requests'));
  assert.equal(result.headers['access-control-allow-origin'], 'http://localhost:4000');
  assert.equal(result.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(result.headers['cross-origin-resource-policy'], 'same-origin');
});
