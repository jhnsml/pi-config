import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

export default function hermesApproval(pi: ExtensionAPI) {
  let pending = false;
  pi.on('tool_call', async (event, ctx) => {
    if (event.toolName !== 'skill_manage' || event.input.action !== 'create') return;

    const denied = { block: true as const, reason: 'Hermes skill creation requires individual interactive approval. Do not retry or write the file directly.' };
    if (ctx.mode !== 'tui' || !ctx.hasUI || ctx.signal?.aborted || pending) return denied;

    const { name, scope, description } = event.input;
    if (typeof name !== 'string' || typeof description !== 'string' || (scope !== 'global' && scope !== 'project')) return denied;
    pending = true;
    try {
      const title = `Create ${scope} Hermes skill ${JSON.stringify(name)}?\n${JSON.stringify(description)}`;
      const choice = await ctx.ui.select(title, ['Cancel', 'Create once'], { signal: ctx.signal });
      if (choice === 'Create once' && !ctx.signal?.aborted) return;
    } catch {
      // A failed or dismissed dialog is not consent.
    } finally {
      pending = false;
    }
    return denied;
  });
}
