import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { savedItem } from './scenario-fixtures.mjs';

const html = () => fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function applicationScript() {
  return fs.readFileSync(new URL('../public/dashboard.js', import.meta.url), 'utf8');
}

function memoryHost() {
  const node = (kind, extra = {}) => ({ kind, children: [], parent: null, props: {}, text: '', ...extra });
  const detach = (child) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
    child.parent = null;
  };
  return {
    root: node('root'),
    options: {
      createElement: (tag) => node('element', { tag }),
      createText: (text) => node('text', { text }),
      createComment: (text) => node('comment', { text }),
      setText: (target, text) => { target.text = text; },
      setElementText(target, text) { target.text = text; target.children = []; },
      insert(child, parent, anchor = null) {
        detach(child);
        const position = anchor ? parent.children.indexOf(anchor) : parent.children.length;
        parent.children.splice(position, 0, child); child.parent = parent;
      },
      remove: detach,
      parentNode: (target) => target.parent,
      nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] || null,
      patchProp(target, key, previous, value) {
        assert.notEqual(key, 'innerHTML', 'Fetched content must be rendered as text');
        if (value == null) delete target.props[key]; else target.props[key] = value;
      },
    },
  };
}

function nodes(root) { return [root, ...root.children.flatMap(nodes)]; }
function text(root) { return nodes(root).filter((value) => value.kind !== 'comment').map((value) => value.text || '').join(' '); }
async function settled(Vue) { await new Promise(setImmediate); await Vue.nextTick(); }

function renderDashboard(fetch) {
  const context = vm.createContext({ console: { error() {}, warn() {}, log() {} }, setTimeout, clearTimeout },
    { codeGeneration: { strings: false, wasm: false } });
  const parseInRealm = vm.runInContext('JSON.parse', context);
  context.fetch = async (url) => {
    const response = await fetch(url);
    return { ok: response.ok, async json() {
      // Browser Response.json() creates objects in the same realm as Vue.
      return parseInRealm(JSON.stringify(await response.json()));
    } };
  };
  const localVue = new URL('../public/vendor/vue-3.5.44.global.prod.js', import.meta.url);
  vm.runInContext(fs.readFileSync(localVue, 'utf8'), context);
  const Vue = context.Vue;
  let options;
  const originalCreateApp = Vue.createApp;
  Vue.createApp = (value) => { options = value; return { mount() {} }; };
  vm.runInContext(applicationScript(), context);
  Vue.createApp = originalCreateApp;
  assert.equal(typeof options.render, 'function', 'A render function must replace runtime template compilation');
  assert.equal(options.template, undefined);
  const host = memoryHost();
  const app = Vue.createRenderer(host.options).createApp(options);
  const instance = app.mount(host.root);
  return { Vue, root: host.root, instance, unmount: () => app.unmount() };
}

test('dashboard HTML uses only ordered same-origin scripts and an inert mount shell', () => {
  const source = html();
  const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 2);
  const urls = scripts.map(([, attributes, body]) => {
    assert.equal(body.trim(), '', 'Inline scripts violate the existing Helmet policy');
    assert.match(attributes, /\bdefer\b/);
    assert.doesNotMatch(attributes, /\basync\b/);
    const url = attributes.match(/\bsrc="([^"]+)"/)?.[1];
    assert.match(url || '', /^\/assets\//);
    return url;
  });
  assert.match(urls[0], /\/vendor\/vue-3\.5\.44\.global\.prod\.js$/);
  assert.equal(urls[1], '/assets/dashboard.js');
  assert.match(source, /href="\/assets\/vendor\/tailwind-2\.2\.19\.min\.css"/);
  assert.doesNotMatch(source, /<script\b[^>]*src="https?:/i);
  assert.doesNotMatch(source, /\b(?:v-if|v-for|v-on|onclick)\s*=|@click|\{\{/i);
});

test('real verified Vue renders completed data as text with string code generation disabled', async (t) => {
  const unsafeText = '<img src=x onerror="synthetic()">';
  const { Vue, root, unmount } = renderDashboard(async (url) => ({ ok: true, async json() {
    return url === '/api/scenarios'
      ? [{ scenario: { title: 'Synthetic recovered scenario', description: 'A synthetic description' }, items: [savedItem({ item: unsafeText })] }]
      : { isGenerating: false, hasError: true, error: 'Synthetic interruption; retained completed data' };
  } }));
  t.after(unmount);
  await settled(Vue);
  assert.match(text(root), /Synthetic recovered scenario/);
  assert.ok(text(root).includes(unsafeText));
  for (const expected of ['Synthetic estimate', 'Synthetic event', 'Synthetic group', 'Synthetic idea', 'Earlier', 'Expected', 'Later']) assert.ok(text(root).includes(expected), expected);
  assert.equal(nodes(root).some((value) => value.tag === 'img' || value.tag === 'script'), false);
  assert.ok(nodes(root).some((value) => value.props.role === 'alert' && text(value).includes('Synthetic interruption')));
  const button = nodes(root).find((value) => value.tag === 'button');
  assert.equal(button.props.type, 'button');
  assert.equal(typeof button.props.onClick, 'function');
  const download = nodes(root).find((value) => value.tag === 'a' && value.props.href === '/api/scenarios/export');
  assert.ok(download && Object.hasOwn(download.props, 'download'));
});

test('real Vue preserves interpolation text for object-valued description and status error', async (t) => {
  const { Vue, root, unmount } = renderDashboard(async (url) => ({ ok: true, async json() {
    return url === '/api/scenarios'
      ? [{ scenario: { title: 'Synthetic object metadata', description: { message: 'Synthetic description detail' } }, items: [savedItem()] }]
      : { isGenerating: false, hasError: true, error: { message: 'Synthetic status detail' } };
  } }));
  t.after(unmount);
  await settled(Vue);
  assert.ok(text(root).includes('Synthetic description detail'));
  assert.ok(text(root).includes('Synthetic status detail'));
  assert.equal(nodes(root).some((value) => value.tag === 'img' || value.tag === 'script'), false);
});

test('real Vue refresh exposes loading then retains rendered progress on failed reads', async (t) => {
  let failRefresh = false; let release;
  const calls = [];
  const { Vue, root, unmount } = renderDashboard(async (url) => {
    calls.push(url);
    if (failRefresh) return await new Promise((resolve) => { release = () => resolve({ ok: false }); });
    return { ok: true, async json() { return url === '/api/scenarios'
      ? [{ scenario: { title: 'Retained on refresh' }, items: [savedItem()] }]
      : { isGenerating: false, hasError: false }; } };
  });
  t.after(unmount);
  await settled(Vue);
  failRefresh = true;
  nodes(root).find((value) => value.tag === 'button').props.onClick();
  await Vue.nextTick();
  assert.equal(Boolean(nodes(root).find((value) => value.tag === 'button').props.disabled), true);
  assert.ok(nodes(root).some((value) => value.props.role === 'status' && /Loading/.test(text(value))));
  release();
  await settled(Vue);
  assert.equal(Boolean(nodes(root).find((value) => value.tag === 'button').props.disabled), false);
  assert.match(text(root), /Retained on refresh/);
  assert.ok(nodes(root).some((value) => value.props.role === 'alert' && /Failed to load saved scenarios/.test(text(value))));
  assert.ok(calls.every((url) => url === '/api/scenarios' || url === '/api/status'));
});
