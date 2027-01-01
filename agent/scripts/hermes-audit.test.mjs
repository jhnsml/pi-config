import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { audit } from './hermes-audit.mjs';

test('reports global skill review candidates without modifying files or exposing session data', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hermes-audit-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  assert.equal((await audit(root)).total, 0);
  const skill = async (name, metadata = '', description = name) => {
    const dir = join(root, 'pi-hermes-memory/skills', name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), `---\nname: "${name}"\ndescription: "${description}"\ncreated: "2025-01-01"\n${metadata}\n---\n`);
  };
  await skill('manual', 'disable-model-invocation: true');
  await skill('new', 'updated: "2026-11-29"');
  await skill('old', '', 'Inspect offline browser snapshots');
  await skill('other', '', 'Inspect offline browser snapshots');
  await skill('used');
  const entry = (id, name, args, timestamp = '2026-11-25') => JSON.stringify({
    timestamp, message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
  });
  const session = async (dir, name, data) => {
    await mkdir(join(root, 'sessions', dir), { recursive: true });
    await writeFile(join(root, 'sessions', dir, `${name}.jsonl`), data);
  };
  const direct = entry('a', 'read', { path: '/private/pi-hermes-memory/skills/used/SKILL.md' });
  await session('private', 'first', [direct, entry('b', 'codemode', { code: '/pi-hermes-memory/skills/old/SKILL.md' }, '2026-10-01'),
    entry('c', 'read', { path: '/projects-memory/repo/skills/other/SKILL.md' }), '{SKILL.md'].join('\n'));
  await session('private', 'second', entry('d', 'skill_manage', { action: 'view', skill_id: 'global:used' }));
  await session('private', 'fork', direct);
  const result = await audit(root, Date.parse('2026-12-01'));
  assert.deepEqual(result, { days: 30, total: 5, referenced: 1, manual: ['manual'], quiet: ['old', 'other'],
    local: ['used'], overlap: ['old + other'], malformed: 1 });
  const original = await readFile(join(root, 'sessions/private/first.jsonl'), 'utf8');
  assert.equal(original.split('\n')[0], direct);
  await session('elsewhere', 'third', entry('e', 'codemode', { code: "read('/pi-hermes-memory/skills/used/SKILL.md')" }));
  assert.deepEqual((await audit(root, Date.parse('2026-12-01'))).local, []);
});
