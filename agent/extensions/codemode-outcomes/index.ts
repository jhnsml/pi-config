import type { CodemodeToolDetails, ExtensionAPI, ToolResultEvent } from '@earendil-works/pi-coding-agent';

const simpleRg = /^[ \t]*rg[ \t]+[^\r\n;&|<>`$()]+$/;
const missingIndex = /^(?:The project at .+ (?:isn't|is not) indexed with codegraph|No (?:CodeGraph )?index (?:was )?found\b)/i;

// Only retain short labels, never the child's arguments, output, or error text.
function diagnostic(event: ToolResultEvent): string | undefined {
  const data = event.structuredContent;
  if (event.toolName === 'bash' && data && typeof data === 'object' && 'exit_code' in data) {
    const code = data.exit_code;
    if (typeof code !== 'number' || code === 0) return;
    const command = event.input.command;
    // A pipeline or compound command may have returned some other program's status.
    if (code === 1 && typeof command === 'string' && simpleRg.test(command)) {
      return 'rg: no matches';
    }
    return `bash: exit ${code}`;
  }
  if (event.toolName.startsWith('mcp__codegraph__')) {
    const first = event.content[0];
    if (first?.type === 'text' && missingIndex.test(first.text)) {
      return 'CodeGraph: index unavailable';
    }
  }
}

export default function codemodeOutcomes(pi: ExtensionAPI) {
  // Let Pi truncate and save the full text. Explicit script options take precedence.
  pi.on('tool_call', (event) => {
    if (event.toolName !== 'codemode') return;
    const { code } = event.input;
    if (typeof code !== 'string' || !code.trim() || code.trimStart().startsWith('// @options:')) return;
    event.input.code = '// @options: {"max_output_tokens": 4000}\n' + code;
  });

  const labels = new Map<string, string>();
  pi.on('turn_end', () => labels.clear());

  pi.on('tool_result', (event) => {
    if (event.parentToolCallId) {
      const label = diagnostic(event);
      if (label) labels.set(event.toolCallId, label);
      return;
    }
    if (event.toolName !== 'codemode') return;

    // The final manifest also covers calls that were blocked before tool_result.
    const calls = (event.details as CodemodeToolDetails | undefined)?.calls;
    if (!Array.isArray(calls)) return;
    const items: string[] = [];
    let count = 0;
    for (const [i, call] of calls.entries()) {
      const label = labels.get(call.id);
      labels.delete(call.id);
      if (!label && call.status === 'ok') continue;
      count++;
      if (items.length < 5) {
        const name = call.name.replace(/[^\w.-]/g, '_').slice(0, 48);
        items.push(`#${i + 1} ${label ?? `${name}: ${call.status}`}`);
      }
    }
    if (!count) return;
    if (count > items.length) items.push(`+${count - items.length} more`);

    // Pi hides the first (script header) block and previews the start of the rest.
    const content = [...event.content];
    const header = content[0];
    const afterHeader = header?.type === 'text' && /^Script (completed|failed)\n/.test(header.text);
    content.splice(afterHeader ? 1 : 0, 0, {
      type: 'text',
      text: `Child outcomes (${count}/${calls.length} flagged): ${items.join('; ')}\n`,
    });
    return { content, structuredContent: event.structuredContent };
  });
}
