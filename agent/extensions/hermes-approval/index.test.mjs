import assert from 'node:assert/strict';
import test from 'node:test';
import register from './index.ts';

const create = { toolName: 'skill_manage', input: { action: 'create', name: 'demo', description: 'Test', scope: 'global' } };
function fixture(select) {
  let handler;
  register({ on(name, fn) { assert.equal(name, 'tool_call'); handler = fn; } });
  return (event = create, options = {}) => handler(event, { mode: 'tui', hasUI: true, ui: { select }, ...options });
}

test('approval applies to one creation and defaults to cancel', async () => {
  const answers = ['Create once', 'Cancel', undefined];
  const run = fixture(async (title, choices) => {
    assert.match(title, /global.*demo/);
    assert.equal(choices[0], 'Cancel');
    return answers.shift();
  });
  assert.equal(await run(), undefined);
  assert.equal((await run()).block, true);
  assert.equal((await run()).block, true);
});

test('nested project creations cannot bypass approval, including when another prompt is open', async () => {
  const event = { ...create, parentToolCallId: 'codemode', input: { ...create.input, scope: 'project' } };
  let finish;
  const run = fixture(title => {
    assert.match(title, /project.*demo/);
    return new Promise(resolve => { finish = resolve; });
  });
  const pending = run(event);
  assert.equal((await run()).block, true);
  finish('Create once');
  assert.equal(await pending, undefined);
});

test('blocks when noninteractive, aborted or UI fails; preserves other operations', async () => {
  const run = fixture(() => 'Create once');
  for (const options of [{ mode: 'rpc' }, { mode: 'print' }, { mode: 'json' }, { hasUI: false }, { signal: AbortSignal.abort() }, { ui: {} }]) {
    assert.equal((await run(create, options)).block, true);
  }
  for (const action of ['view', 'edit', 'update', 'patch', 'delete']) {
    assert.equal(await run({ toolName: 'skill_manage', input: { action } }, { hasUI: false }), undefined);
  }
  assert.equal(await run({ ...create, toolName: 'memory_add' }, { hasUI: false }), undefined);
});
