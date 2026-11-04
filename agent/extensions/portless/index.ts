import { Type } from '@earendil-works/pi-ai';
import { defineTool, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { resolve } from 'node:path';
import { PortlessManager } from './manager.mjs';

export default function (pi: ExtensionAPI) {
  const manager = new PortlessManager();
  pi.registerTool(defineTool({
    name: 'portless',
    label: 'Portless',
    description: 'Manage local development servers with stable Portless URLs. Actions: status (installation/proxy health and routes), start (worktree-aware URL and bounded readiness wait), logs, stop. Uses Homebrew Node for Portless and fnm with the nearest .node-version/.nvmrc for project commands, otherwise inherited PATH. Only this Pi runtime’s managed ids can be stopped. Its servers stop on session shutdown/reload; the shared proxy is never stopped. Requires a manually initialized proxy: portless proxy start. Does not install software, trust certificates, enable sharing, force route takeovers, or edit project scripts. Logs may contain application secrets.',
    promptGuidelines: [
      'Prefer portless for starting project HTTP dev servers when named local URLs or parallel worktrees are useful. Check status first.',
      'Choose a stable base name per app; Portless adds linked-worktree branch prefixes. Pass executable and arguments as a command array, never a shell string. Omit command to run the configured package script (default dev).',
      'A readiness timeout leaves the process managed: inspect logs/status before retrying. Use the returned id for logs/stop. Do not stop another pane’s servers.',
    ],
    parameters: Type.Object({
      action: Type.Union(['status', 'start', 'logs', 'stop'].map(value => Type.Literal(value))),
      cwd: Type.Optional(Type.String({ description: 'Project directory, absolute or relative to current cwd. Defaults to current cwd.' })),
      name: Type.Optional(Type.String({ description: 'Required for start: stable lowercase base app name, e.g. myapp or api.myapp. Worktree prefix is automatic.' })),
      command: Type.Optional(Type.Array(Type.String(), { description: 'Executable and arguments, e.g. ["pnpm","dev"] or ["npm","run","dev"]. Omit to use configured package script.' })),
      id: Type.Optional(Type.String({ description: 'Required for logs/stop: managed id returned by start/status in this Pi runtime.' })),
      waitSeconds: Type.Optional(Type.Number({ minimum: 1, maximum: 120, description: 'Start readiness deadline, default 30 seconds. Timeout is not proof of failure.' })),
    }),
    outputSchema: Type.Object({ success: Type.Boolean(), result: Type.Optional(Type.Unknown()), error: Type.Optional(Type.String()) }),
    async execute(_callId, params, signal, _onUpdate, ctx) {
      try {
        let result: unknown;
        switch (params.action) {
          case 'status': result = await manager.status(resolve(ctx.cwd, params.cwd ?? '.'), signal); break;
          case 'start': {
            if (!params.name) throw new Error('name is required for start.');
            result = await manager.start({ cwd: resolve(ctx.cwd, params.cwd ?? '.'), name: params.name, command: params.command, waitSeconds: params.waitSeconds }, signal);
            break;
          }
          case 'logs':
          case 'stop': {
            if (!params.id) throw new Error('id is required for logs/stop.');
            result = params.action === 'logs' ? manager.logs(params.id) : await manager.stop(params.id);
            break;
          }
        }
        const data = { success: true, result };
        return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], details: data, structuredContent: data };
      } catch (error) {
        const data = { success: false, error: error instanceof Error ? error.message : String(error) };
        return { content: [{ type: 'text', text: data.error }], details: data, structuredContent: data, isError: true };
      }
    },
  }));
  pi.on('session_shutdown', async () => { await manager.shutdown(); });
}
