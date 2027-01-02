import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('shared mobile navigation is injected only into the intended botz hosts', () => {
  const enabled = ['botz.ai.conf', ...['mcp', 'swarm', 'evo', 'auth', 'analysis'].map(n => 'botz.ai-sub-' + n + '.conf')];
  for (const file of fs.readdirSync(new URL('../nginx-conf/', import.meta.url)).filter(f => f.endsWith('.conf'))) {
    const conf = read('nginx-conf/' + file);
    const count = (conf.match(/sub_filter '<\/head>'/g) || []).length;
    assert.equal(count, enabled.includes(file) ? 1 : 0, file);
    if (count) {
      assert.match(conf, /location = \/_botz-mobile-nav\.js \{\s*alias \/usr\/share\/nginx\/html\/botz-mobile-nav\.js;/);
      assert.match(conf, /<script defer src="\/_botz-mobile-nav\.js">/);
    }
  }
});

test('shared mobile navigation is valid JavaScript and preserves existing drawers', () => {
  const source = read('www/botz-mobile-nav.js');
  assert.doesNotThrow(() => new vm.Script(source));
  for (const id of ['#zs-nav-toggle', '#nav-collapse', '#menu', '#nav-toggle']) assert.ok(source.includes(id), id);
});
