import assert from 'node:assert/strict';
import test from 'node:test';
import codemodeOutcomes from './index.ts';

const text = (text) => ({ type: 'text', text });
const header = text('Script completed\nWall time 0.1 seconds\nOutput:\n');
const batch = (...calls) => ({
  toolName: 'codemode', toolCallId: 'a', content: [header, text('partial output')], details: { calls },
});

function fixture() {
  const handlers = {};
  codemodeOutcomes({
    on: (name, handler) => { handlers[name] = handler; },
    registerCommand: (name, command) => { handlers[name] = command.handler; },
  });
  return handlers;
}

test('uses the Pi output budget only for Codemode scripts without options', () => {
  const { tool_call } = fixture();
  const input = { code: 'return 42' };
  tool_call({ toolName: 'codemode', input });
  assert.equal(input.code, '// @options: {"max_output_tokens": 4000}\nreturn 42');
  for (const code of ['  // @options: {"max_output_tokens": 0}\nreturn 1', '// @options: {"timeout_ms": 500}\nreturn 1', '']) {
    const script = { code };
    tool_call({ toolName: 'codemode', input: script });
    assert.equal(script.code, code);
  }
  const other = { code: 'unrelated' };
  tool_call({ toolName: 'other', input: other });
  assert.equal(other.code, 'unrelated');
});

test('leaves direct tools, clean batches and missing manifests unchanged', () => {
  const { tool_result } = fixture();
  assert.equal(tool_result({ toolName: 'read', isError: true }), undefined);
  assert.equal(tool_result(batch({ id: 'a/1', name: 'read', status: 'ok' })), undefined);
  assert.equal(tool_result({ toolName: 'codemode', content: [text('no manifest')] }), undefined);
});

test('reports blocked and cancelled calls without leaking their arguments or changing the parent status', () => {
  const { tool_result } = fixture();
  const event = batch(
    { name: 'read', status: 'ok' },
    { name: 'gh', status: 'error', args: 'private', error: 'secret' },
    { name: 'bash', status: 'cancelled' },
  );
  const patch = tool_result(event);
  assert.deepEqual(patch.content, [header, text('Child outcomes (2/3 flagged): #2 gh: error; #3 bash: cancelled\n'), text('partial output')]);
  assert.equal('isError' in patch, false);
  assert.equal(event.content.length, 2);
});

test('matches out-of-order results by call ID and does not infer no-match from pipelines', () => {
  const { tool_result } = fixture();
  const commands = ['rg foo src', 'rg foo | sort', 'npm test', 'rg foo; false'];
  const calls = commands.map((_, i) => ({ id: `a/${i}`, name: 'bash', status: 'error' }));
  for (const i of [2, 3, 0, 1]) {
    tool_result({ parentToolCallId: 'a', toolCallId: calls[i].id, toolName: 'bash',
      input: { command: commands[i] }, structuredContent: { exit_code: 1 } });
  }
  assert.match(tool_result(batch(...calls)).content[1].text,
    /#1 rg: no matches; #2 bash: exit 1; #3 bash: exit 1; #4 bash: exit 1/);
});

test('identifies an unindexed worktree even on ok and clears abandoned diagnostics', () => {
  const { tool_result, turn_end } = fixture();
  const name = 'mcp__codegraph__codegraph_explore';
  const child = { parentToolCallId: 'a', toolCallId: 'a/1', toolName: name,
    content: [text("The project at /private/example isn't indexed with codegraph (no .codegraph/ directory found)")] };
  const event = batch({ id: 'a/1', name, status: 'ok' });
  tool_result(child);
  assert.equal(tool_result(event).content[1].text, 'Child outcomes (1/1 flagged): #1 CodeGraph: index unavailable\n');
  tool_result(child);
  turn_end();
  assert.equal(tool_result(event), undefined);
});

test('measures UTF-8 previews once, excludes headers and images, and resets on session start', async () => {
  const handlers = fixture();
  const send = (n) => handlers.tool_result({ toolName: 'codemode', content: [header,
    { type: 'image', data: 'a'.repeat(32000) }, text('é'.repeat(n / 2))] });
  handlers.tool_result({ ...batch(), parentToolCallId: 'nested' });
  assert.equal(send(4094), undefined);
  assert.equal(send(4096), undefined);
  assert.match(send(12288).content[1].text, /large preview/);
  assert.match(send(24576).content[1].text, /Filter/);
  let report;
  const stats = () => handlers['codemode-stats']('', { ui: { notify: s => { report = s; } } });
  await stats();
  assert.match(report, /4 results, 45054 bytes total, 24576 bytes peak/);
  assert.match(report, /12 KiB: 1 .*24 KiB: 1 .*24 KiB: 1/);
  handlers.session_start();
  await stats();
  assert.match(report, /0 results, 0 bytes/);
});

test('combines child diagnostics and size warnings without truncating or losing structured output', () => {
  const { tool_result } = fixture();
  const event = batch({ name: 'read', status: 'error' });
  event.content = [text('x'.repeat(25000))];
  event.structuredContent = { ok: false };
  const patch = tool_result(event);
  assert.match(patch.content[0].text, /Child outcomes.*\nCodemode:.*Filter/);
  assert.equal(patch.content[1], event.content[0]);
  assert.equal(patch.structuredContent, event.structuredContent);
});

test('limits long summaries and preserves original failure output', () => {
  const { tool_result } = fixture();
  const event = batch(...Array.from({ length: 50 }, () => ({ name: 'read', status: 'error' })));
  event.content = [text('Script failed\n'), text('Script error: original')];
  const patch = tool_result({ ...event, isError: true });
  assert.match(patch.content[1].text, /50\/50 flagged.*#5 read: error; \+45 more/);
  assert.deepEqual(patch.content.at(-1), event.content.at(-1));
  assert.equal('isError' in patch, false);
});
