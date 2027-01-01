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
  const emptyStats = () => ({ results: 0, bytes: 0, peak: 0, medium: 0, large: 0, over: 0 });
  let stats = emptyStats();
  pi.on('session_start', () => {
    labels.clear();
    stats = emptyStats();
  });
  pi.registerCommand('codemode-stats', {
    description: 'Show Codemode text preview sizes since session start or reload',
    handler: async (_, ctx) => {
      ctx.ui.notify([
        `Codemode previews: ${stats.results} results, ${stats.bytes} bytes total, ${stats.peak} bytes peak`,
        `4–<12 KiB: ${stats.medium} · 12–<24 KiB: ${stats.large} · ≥24 KiB: ${stats.over}`,
      ].join('\n'), 'info');
    },
  });
  pi.on('turn_end', () => labels.clear());

  pi.on('tool_result', (event) => {
    if (event.parentToolCallId) {
      const label = diagnostic(event);
      if (label) labels.set(event.toolCallId, label);
      return;
    }
    if (event.toolName !== 'codemode') return;

    // The final manifest also covers calls that were blocked before tool_result.
    const manifest = (event.details as CodemodeToolDetails | undefined)?.calls;
    const calls = Array.isArray(manifest) ? manifest : [];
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
    if (count > items.length) items.push(`+${count - items.length} more`);
    const notes = count ? [`Child outcomes (${count}/${calls.length} flagged): ${items.join('; ')}`] : [];

    // Measure returned text, not the hidden header, image data, saved files or our notes.
    const content = [...event.content];
    const header = content[0];
    const start = header?.type === 'text' && /^Script (completed|failed)\n/.test(header.text) ? 1 : 0;
    let bytes = 0;
    for (const block of content.slice(start)) {
      if (block.type === 'text') bytes += Buffer.byteLength(block.text);
    }
    stats.results++;
    stats.bytes += bytes;
    stats.peak = Math.max(stats.peak, bytes);
    const kib = bytes / 1024;
    if (kib >= 24) {
      stats.over++;
      notes.push(`Codemode: ${kib.toFixed(1)} KiB. Filter to relevant fields or lines next time.`);
    } else if (kib >= 12) {
      stats.large++;
      notes.push(`Codemode: large preview (${kib.toFixed(1)} KiB).`);
    } else if (kib >= 4) stats.medium++;

    if (!notes.length) return;
    content.splice(start, 0, { type: 'text', text: notes.join('\n') + '\n' });
    return { content, structuredContent: event.structuredContent };
  });
}
