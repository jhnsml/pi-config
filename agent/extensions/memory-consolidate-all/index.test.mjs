import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './workflow.mjs';

test('reject ambiguous and unknown flags', () => {
  for (const args of ['--global --project a', '--project', '--project --dry-run', '--apply']) assert.throws(() => parseArgs(args));
});

// Run with node --test (process isolation). Test the installed SDK and Hermes, but no live provider or browser.
test('Pi command: inventory, selection, approval, backup, conflict detection and Hermes commit', async t => {
  const sdk = process.env.PI_SDK ?? join(homedir(), '.local/share/pi-cli/lib/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'consolidate-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agentDir = join(home, 'agent');
  const backups = join(agentDir, 'consolidation-backups');
  const globalDir = join(agentDir, 'pi-hermes-memory');
  const projectDir = join(agentDir, 'projects-memory', 'alpha');
  for (const dir of [globalDir, projectDir]) mkdirSync(dir, { recursive: true });
  const globalFile = join(globalDir, 'USER.md');
  const projectFile = join(projectDir, 'MEMORY.md');
  const old = 'Keep this durable project convention about testing offline. '.repeat(4).trim();
  writeFileSync(globalFile, 'Global preference');
  writeFileSync(projectFile, old);
  writeFileSync(join(agentDir, 'hermes-memory-config.json'), JSON.stringify({llmModelOverride:'test/model',projectCharLimit:100,reviewTransport:'direct'}));
  writeFileSync(join(home,'plannotator'), `#!/bin/sh
if [ "$1" = --version ]; then exit 0; fi
[ "$1" = annotate ] && [ "$3" = --gate ] && [ "$4" = --json ] || exit 1
if [ "$DECISION" = tamper ]; then echo changed >> "$2"; fi
if [ "$DECISION" = stale ]; then echo changed >> "$PROJECT_FILE"; fi
if [ "$DECISION" = reject ]; then echo '{"decision":"dismissed"}'; else echo '{"decision":"approved"}'; fi
`, {mode:0o700});
  Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: agentDir, PATH: home, PROJECT_FILE: projectFile });
  const {DefaultResourceLoader, SettingsManager, SessionManager, createAgentSession, ModelRuntime} = await import(sdk);
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd:home, agentDir, settingsManager, additionalExtensionPaths:[fileURLToPath(new URL('index.ts', import.meta.url))] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ refreshOnCreate:false });
  const {session} = await createAgentSession({cwd:home, modelRuntime, settingsManager, resourceLoader, sessionManager:SessionManager.inMemory(home)});
  t.after(() => session.dispose());
  await session.bindExtensions({});
  const command = session.extensionRunner.getRegisteredCommands().find(c => c.name === 'memory-consolidate-all');
  const messages = [];
  let calls = 0, confirm = true, available = true, includeGlobal = false;
  const ctx = {
    mode:'tui', hasUI:true, isIdle:()=>true, sessionManager:session.sessionManager,
    ui:{ notify: m=>messages.push(m), setStatus() {}, confirm:async()=>confirm },
    modelRegistry:{ getAll:()=>available ? [{provider:'test',id:'model'}] : [], getApiKeyAndHeaders:async()=>({ok:true,apiKey:'fake'}),
      streamSimple(model, request) {
        calls++;
        assert.equal(model.id,'model');
        const prompt = JSON.stringify(request);
        const global = prompt.includes('Global preference');
        assert.notEqual(global, prompt.includes(old));
        assert(!global || includeGlobal);
        const operations = global ? [] : [{action:'replace',old_text:old,content:'Test offline.'}];
        return {result:async()=>({stopReason:'stop',content:[{type:'text',text:JSON.stringify({operations})}]})};
      },
    },
  };
  async function run(args, decision='reject') {
    process.env.DECISION=decision;
    messages.length=0;
    await command.handler(args,ctx);
    return messages.join('\n');
  }
  assert.match(await run('--dry-run'), /2 stores/);
  assert.match(await run('--global --dry-run'), /user:/);
  assert.doesNotMatch(await run('--over-budget --dry-run'), /user:/);
  assert.match(await run('--project ../alpha'), /Unknown project/);
  available=false;
  assert.match(await run(''), /unavailable/);
  available=true;
  confirm=false;
  await run('');
  assert.equal(calls,0);
  assert(!existsSync(backups));
  confirm=true;
  assert.match(await run('--project alpha'), /Not approved/);
  assert.equal(readFileSync(projectFile,'utf8'), old);
  assert.match(await run('--project alpha','tamper'), /Review changed/);
  assert.match(await run('--project alpha','stale'), /Memory changed/);
  assert.equal(readFileSync(projectFile,'utf8'), old+'changed\n');
  writeFileSync(projectFile,old);
  includeGlobal=true;
  const before = calls;
  assert.match(await run('','approved'), /Verified 1/);
  assert.equal(calls,before+2);
  assert.match(readFileSync(projectFile,'utf8'), /Test offline/);
  assert.equal(readFileSync(globalFile,'utf8'),'Global preference');
  for (const dir of readdirSync(backups)) {
    const manifest = JSON.parse(readFileSync(join(backups,dir,'manifest.json'),'utf8'));
    for (const {file,label} of manifest) assert.equal(readFileSync(join(backups,dir,file),'utf8'), label === 'user' ? 'Global preference' : old);
  }
});
