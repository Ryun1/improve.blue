import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIB = join(import.meta.dirname, '..');
const readme = readFileSync(join(LIB, 'README.md'), 'utf8');

test("the README's table of modules names every module and every export", () => {
  const modules = [...readdirSync(join(LIB, 'src')).filter((f) => f.endsWith('.ts')), ...readdirSync(join(LIB, 'src/steps')).map((f) => `steps/${f}`)];
  for (const m of modules) {
    const row = readme.split('\n').find((l) => l.startsWith(`| \`${m}\` |`));
    assert.ok(row, `README.md has no row for ${m}`);
    const text = readFileSync(join(LIB, 'src', m), 'utf8');
    for (const [, name] of text.matchAll(/^export (?:async )?(?:function|const|type|class) (\w+)/gm))
      assert.ok(new RegExp(`\`${name}\``).test(row), `README.md's row for ${m} does not name ${name}`);
  }
});
