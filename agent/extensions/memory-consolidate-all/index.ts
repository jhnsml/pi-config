import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { execFile } from 'node:child_process';
import { realpath, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { backup, inventory, parseArgs, runReview } from './workflow.mjs';

const exec = promisify(execFile);

export default function register(pi: ExtensionAPI) {
  let busy = false;
  pi.registerCommand('memory-consolidate-all', {
    description: 'Review Hermes consolidations: [--dry-run] [--over-budget] [--global | --project NAME]',
    async handler(args, ctx) {
      if (!ctx.hasUI || ctx.mode !== 'tui' || busy || !ctx.isIdle()) {
        ctx.ui.notify('Use an idle interactive Pi session for memory consolidation.', 'warning');
        return;
      }
      busy = true;
      let dir = '';
      try {
        const options = parseArgs(args);
        const root = await realpath(getAgentDir());
        const file = join(root, 'hermes-memory-config.json');
        const raw = JSON.parse(await readFile(file, 'utf8'));
        // Use the installed Hermes store, content checks and direct proposal transport.
        // Load only on demand so a missing or incompatible Hermes cannot break Pi startup.
        const { loadConfig } = await import('../../npm/node_modules/pi-hermes-memory/src/config.ts');
        const { MemoryStore } = await import('../../npm/node_modules/pi-hermes-memory/src/store/memory-store.ts');
        const config = loadConfig(file);
        if (config.memoryDir || config.projectsMemoryDir !== 'projects-memory' || config.reviewTransport !== 'direct' ||
            !raw.llmModelOverride || raw.llmModelOverride !== config.llmModelOverride) {
          throw Error('Expected default storage roots, direct transport and an exact Hermes model override.');
        }
        const items = await inventory(root, config, MemoryStore, options);
        if (!items.length) return ctx.ui.notify('No matching nonempty stores.', 'info');
        const summary = items.map(({ label, state }) => `${label}: ${state.usage}/${state.goal}`).join('\n');
        if (options.dry) return ctx.ui.notify(`Inventory only (${items.length} stores, characters/goal):\n${summary}`, 'info');
        const ref = config.llmModelOverride;
        const model = ctx.modelRegistry.getAll().find(m => `${m.provider}/${m.id}` === ref);
        if (!model) throw Error(`Model unavailable: ${ref}. No fallback or provider request.`);
        const { requestConsolidationProposal } = await import('../../npm/node_modules/pi-hermes-memory/src/handlers/consolidation-proposal.ts');
        await exec('plannotator', ['--version'], { timeout: 5000, cwd: root });
        if (!await ctx.ui.confirm('Generate memory proposals?',
          `Back up these ${items.length} stores locally and send each separately to ${ref}? Model usage may incur charges. Plannotator will show private memory edits before any are applied.\n${summary}`)) return;
        const signal = ctx.signal;
        dir = await backup(root, items);
        const message = await runReview(items, dir, {
          signal,
          progress: (status: string) => ctx.ui.setStatus('memory-consolidate-all', status),
          propose: ({ target, toolTarget, state }: typeof items[number]) => requestConsolidationProposal({
            target, toolTarget, entries: state.entries, scoped: false, config, signal,
            directCtx: { model, modelRegistry: ctx.modelRegistry, sessionManager: ctx.sessionManager },
            timeoutMs: Math.min(config.consolidationTimeoutMs, 45000),
          }),
          approve: async (path: string) => {
            const { stdout } = await exec('plannotator', ['annotate', path, '--gate', '--json'], {
              cwd: dirname(path), signal, timeout: 30 * 60 * 1000,
            });
            const decision = JSON.parse(stdout);
            return decision.decision === 'approved' && !decision.feedback && !decision.annotationCount;
          },
        });
        ctx.ui.notify(message, 'info');
      } catch (error) {
        // Child CLI errors can include private annotations, stderr or memory text.
        const message = error instanceof Error && error.constructor === Error && !('code' in error)
          ? error.message : 'Consolidation stopped. Check Hermes and Plannotator availability.';
        ctx.ui.notify(message, 'error');
      } finally {
        busy = false;
        ctx.ui.setStatus('memory-consolidate-all', undefined);
        if (dir) ctx.ui.notify(`Private backup: ${dir}`, 'info');
      }
    },
  });
}
