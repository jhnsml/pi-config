import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const usage = 'Usage: /memory-consolidate-all [--global | --project NAME] [--over-budget] [--dry-run]';
const hash = data => createHash('sha256').update(data).digest('hex');

export function parseArgs(args) {
  const options = {};
  const words = args.trim().split(/\s+/).filter(Boolean);
  while (words.length) {
    const flag = words.shift();
    if (flag === '--global' && !options.project) options.global = true;
    else if (flag === '--project' && !options.global && !options.project && words[0] && !words[0].startsWith('-')) options.project = words.shift();
    else if (flag === '--over-budget') options.over = true;
    else if (flag === '--dry-run') options.dry = true;
    else throw Error(usage);
  }
  return options;
}

async function stat(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// Only direct children of the configured memory roots. Never follow a project or file symlink.
export async function inventory(root, config, MemoryStore, options) {
  const items = [];
  async function add(dir, file, target, project) {
    const path = join(dir, file);
    const info = await stat(path);
    if (!info) return;
    if (!info.isFile() || await realpath(path) !== path) throw Error('Refusing a non-regular or redirected memory path.');
    const store = new MemoryStore({ ...config, memoryDir: dir, memoryCharLimit: project ? config.projectCharLimit : config.memoryCharLimit });
    const state = await store.readTargetForConsolidation(target);
    if (state.filePath !== path) throw Error('Unexpected Hermes storage path.');
    if (!state.entries.length || (options.over && state.usage <= state.goal)) return;
    items.push({ label: project ? `project:${project}` : target, target, toolTarget: project ? 'project' : target, store, state });
  }
  if (!options.project) {
    const dir = join(root, 'pi-hermes-memory');
    for (const [file, target] of [['MEMORY.md', 'memory'], ['USER.md', 'user'], ['failures.md', 'failure']]) {
      await add(dir, file, target);
    }
  }
  if (!options.global) {
    const dir = join(root, 'projects-memory');
    const projects = (await stat(dir))?.isDirectory() ? await readdir(dir, { withFileTypes: true }) : [];
    const names = projects.filter(p => p.isDirectory()).map(p => p.name).sort();
    if (options.project && !names.includes(options.project)) throw Error('Unknown project. Use /memory-switch-project to list names.');
    for (const name of names) {
      if (options.project && options.project !== name) continue;
      if (/\p{C}/u.test(name)) throw Error('Unsafe project name.');
      await add(join(dir, name), 'MEMORY.md', 'memory', name);
    }
  }
  return items;
}

async function original(state) {
  if (await realpath(state.filePath) !== state.filePath) throw Error('Memory path changed.');
  const data = await readFile(state.filePath);
  if (hash(data) !== state.revision) throw Error('Memory changed. Start a fresh review.');
  return data;
}

export async function backup(root, items) {
  const base = join(root, 'consolidation-backups');
  await mkdir(base, { recursive: true, mode: 0o700 });
  if (await realpath(base) !== base) throw Error('Refusing redirected backup directory.');
  const dir = await mkdtemp(join(base, 'run-'));
  const manifest = [];
  for (const { label, state } of items) {
    const file = `${manifest.length}.bak`;
    await writeFile(join(dir, file), await original(state), { flag: 'wx', mode: 0o600 });
    manifest.push({ label, file, revision: state.revision });
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return dir;
}

export function reviewText(plans) {
  const lines = ['# Hermes memory consolidation', '', 'Approve only if every listed change is correct. Unlisted facts stay unchanged. Repeated identical entries are edited together.', ''];
  for (const { label, state, edits } of plans) {
    // Indented code blocks prevent entry text from loading images or rendering HTML.
    lines.push('## Store', '', `    ${JSON.stringify(label)} (${state.usage} chars, goal ${state.goal})`, '');
    for (const edit of edits) {
      for (const [prefix, text] of [['-', edit.oldText], ['+', edit.content]]) {
        if (text === undefined) continue;
        const visible = text.replace(/[\p{C}\u2028\u2029]/gu, c => `\\u{${c.codePointAt(0).toString(16)}}`);
        lines.push(`    ${prefix} ${visible}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

export async function runReview(items, dir, { propose, approve, signal, progress }) {
  const plans = [];
  for (const item of items) {
    signal?.throwIfAborted();
    progress(`Proposing: ${item.label}`);
    const result = await propose(item);
    if (!result.ok) throw Error(`${item.label}: ${result.reason}. No changes applied.`);
    if (!result.edits.length) continue;
    if (!result.edits.some(e => e.action === 'add') && result.edits.filter(e => e.action === 'remove').length >= item.state.entries.length) {
      throw Error(`${item.label}: refusing to remove every original entry.`);
    }
    plans.push({ ...item, edits: result.edits });
  }
  if (!plans.length) return 'No changes proposed.';
  signal?.throwIfAborted();
  const report = reviewText(plans);
  const path = join(dir, 'review.md');
  await writeFile(path, report, { flag: 'wx', mode: 0o600 });
  progress('Waiting for Plannotator approval');
  if (!await approve(path)) return 'Not approved. No changes applied.';
  if (await readFile(path, 'utf8') !== report) throw Error('Review changed. No changes applied.');
  // Preflight the whole batch, then let Hermes check each revision again under its write lock.
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  for (const { label, state } of plans) {
    await original(state);
    const index = items.findIndex(item => item.label === label);
    if (manifest[index]?.label !== label || manifest[index].revision !== state.revision ||
        hash(await readFile(join(dir, `${index}.bak`))) !== state.revision) {
      throw Error('Backup changed. No changes applied.');
    }
  }
  let count = 0;
  for (const { label, target, state, store, edits } of plans) {
    try {
      signal?.throwIfAborted();
      await original(state);
      const result = await store.commitConsolidationEdits(target, edits, {
        expectedRevision: state.revision, presentedEntries: state.entries, signal,
        cursor: 0, nextCursor: () => 0, nextBatchChars: 0, nextFastSuccesses: 0,
      });
      if (!result.ok) throw Error(result.reason);
      const after = await store.readTargetForConsolidation(target);
      if (result.warning || after.revision !== result.info.revisionAfter || after.usage >= state.usage) throw Error('verification');
      count++;
    } catch {
      throw Error(`Stopped at ${label}. ${count} prior stores verified. Check this store and the backup before retrying. Run /memory-sync-markdown and /reload.`);
    }
  }
  return `Verified ${count} updated stores. Run /memory-sync-markdown, then /reload to refresh search and active sessions.`;
}
