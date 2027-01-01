// Read-only review of global Hermes skills. Never print session bodies, paths or commands.
import { createReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const day = 86400000;
const literalPath = /(?:^|\/)pi-hermes-memory\/skills\/([\w-]+)\/SKILL\.md\b/g;

// Hermes emits single-line frontmatter. Compare names and descriptions, not skill bodies.
function terms(name, description) {
  const words = `${name} ${description}`.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return new Set(words.filter(w => w.length > 2 && !/^(the|for|and|with|when|use|from|this|that|verify|without)$/.test(w)));
}

async function entries(path) {
  try { return await readdir(path, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function audit(agent, now = Date.now()) {
  const since = now - 30 * day;
  const root = join(agent, 'pi-hermes-memory', 'skills');
  const skills = new Map();
  for (const dir of await entries(root)) {
    if (!dir.isDirectory() || !/^[\w-]+$/.test(dir.name)) continue;
    const skillDir = join(root, dir.name);
    if (!(await entries(skillDir)).some(file => file.isFile() && file.name === 'SKILL.md')) continue;
    const data = await readFile(join(skillDir, 'SKILL.md'), 'utf8');
    const meta = data.split(/^---\s*$/m)[1] ?? '';
    const description = meta.match(/^description: (.*)$/m)?.[1] ?? '';
    const date = meta.match(/^(?:updated|created): ["']?(\d{4}-\d\d-\d\d)/gm)?.at(-1)?.slice(-10);
    skills.set(dir.name, {
      words: terms(dir.name, description), sessions: new Set(), projects: new Set(),
      old: Date.parse(date) < since, manual: /^disable-model-invocation: true\s*$/m.test(meta),
    });
  }

  const sessions = join(agent, 'sessions');
  const seen = new Set();
  let malformed = 0;
  for (const dir of await entries(sessions)) {
    if (!dir.isDirectory()) continue;
    const folder = join(sessions, dir.name);
    for (const file of await entries(folder)) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const lines = createInterface({ input: createReadStream(join(folder, file.name)), crlfDelay: Infinity });
      for await (const line of lines) {
        if (!line.includes('SKILL.md') && !line.includes('skill_manage')) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { malformed++; continue; }
        const time = Date.parse(entry?.timestamp);
        if (!(time >= since && time <= now) || entry.message?.role !== 'assistant' || !Array.isArray(entry.message.content)) continue;
        for (const call of entry.message.content) {
          if (call?.type !== 'toolCall' || !call.id || seen.has(call.id)) continue;
          const args = call.arguments ?? {};
          const names = new Set();
          if (call.name === 'skill_manage' && args.action === 'view' && typeof args.skill_id === 'string' && args.skill_id.startsWith('global:')) {
            names.add(args.skill_id.slice(7));
          } else if (['read', 'bash', 'codemode'].includes(call.name)) {
            const source = args.path ?? args.command ?? args.code;
            if (typeof source === 'string') for (const match of source.matchAll(literalPath)) names.add(match[1]);
          }
          if (!names.size) continue;
          seen.add(call.id);
          for (const name of names) {
            const skill = skills.get(name);
            if (!skill) continue;
            skill.sessions.add(file);
            skill.projects.add(dir.name);
          }
        }
      }
    }
  }

  const manual = [], quiet = [], local = [], overlap = [];
  const names = [...skills.keys()].sort();
  let referenced = 0;
  for (const [i, name] of names.entries()) {
    const skill = skills.get(name);
    if (skill.sessions.size) referenced++;
    if (skill.manual) manual.push(name);
    else if (skill.old && !skill.sessions.size) quiet.push(name);
    if (skill.sessions.size >= 2 && skill.projects.size === 1) local.push(name);
    for (const other of names.slice(i + 1)) {
      const a = skill.words, b = skills.get(other).words;
      const common = [...a].filter(word => b.has(word)).length;
      if (common >= 4 && common / (a.size + b.size - common) >= 0.35) overlap.push(`${name} + ${other}`);
    }
  }
  return { days: 30, total: skills.size, referenced, manual, quiet, local, overlap, malformed };
}

if (import.meta.main) {
  const result = await audit(fileURLToPath(new URL('../', import.meta.url)));
  console.log('Global Hermes skills · 30 days · review only. Literal tool references are not proof of use.');
  console.log('quiet: older, no reference; local: repeated references in one session directory; overlap: similar wording.');
  console.log(JSON.stringify(result, null, 2));
}
