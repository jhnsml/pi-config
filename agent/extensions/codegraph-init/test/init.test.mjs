import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

async function waitFor(fn) {
	for (let i = 0; i < 250; i++) {
		if (fn()) return;
		await delay(20);
	}
	assert.fail(`Timed out: ${fn}`);
}

function fixture(t) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "cg-test-")));
	const root = join(home, "repo ; $x");
	const sub = join(root, "sub");
	const bin = join(home, "bin");
	const db = join(root, ".codegraph/codegraph.db");
	const state = join(home, ".pi/agent/codegraph-init");
	const log = join(home, "runs");
	const gate = join(home, "go");
	const children = new Set();
	mkdirSync(sub, { recursive: true });
	mkdirSync(bin);
	t.after(() => {
		for (const child of children) child.kill();
		rmSync(home, { recursive: true, force: true });
	});
	const git = (...args) =>
		execFileSync("git", args, {
			cwd: root,
			env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
		});
	git("init", "-q");
	for (const name of ["git", "python3"])
		symlinkSync(execFileSync("which", [name], { encoding: "utf8" }).trim(), join(bin, name));
	const cli = join(bin, "codegraph");
	writeFileSync(
		cli,
		`#!/bin/sh
set -eu
[ "$CODEGRAPH_TELEMETRY" = 0 ] || exit 98
[ "$#" = 4 ] && [ "$1" = init ] && [ "$2" = --local-only ] && [ "$3" = --yes ] && [ "$4" = "$(pwd)" ] || exit 99
echo "$$ $PPID" >> "$HOME/runs"
case "$JOB" in
  hold) while [ ! -f "$HOME/go" ] && [ -d "$HOME" ]; do /bin/sleep 0.03; done;;
  interrupt) kill -TERM $$;;
  empty) exit 0;;
  fail) exit 1;;
esac
/bin/mkdir -p .codegraph
echo stub > .codegraph/codegraph.db
[ "$JOB" != partial ]
`,
		{ mode: 0o700 },
	);
	function open(cwd = sub, overrides = {}) {
		const child = spawn(process.execPath, [fileURLToPath(new URL("./session.mjs", import.meta.url))], {
			cwd,
			env: { HOME: home, PATH: bin, MODE: "tui", TRUST: "yes", JOB: "success", GIT_DIR: "/invalid", ...overrides },
			stdio: ["pipe", "pipe", "inherit"],
		});
		children.add(child);
		const closed = once(child, "close").then(([code]) => {
			children.delete(child);
			return code;
		});
		let output = "";
		child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk));
		const messages = () => output.split("\n").slice(0, -1).map(JSON.parse);
		const send = (line) => child.stdin.write(line + "\n");
		const expect = async (pattern) => {
			await waitFor(() => messages().some((message) => pattern.test(message)));
			return messages();
		};
		async function end() {
			child.stdin.end();
			assert.equal(await closed, 0);
			return messages();
		}
		return { child, send, expect, end, closed };
	}
	async function silent(cwd, env, action = "start") {
		const s = open(cwd, env);
		s.send(action);
		assert.deepEqual(await s.end(), []);
	}
	async function prompt(cwd, env, action = "start") {
		const s = open(cwd, env);
		s.send(action);
		const [title] = await s.expect(/Index this worktree/);
		assert.equal(
			title,
			`Index this worktree in the background?\n${JSON.stringify(cwd ? realpathSync(cwd) : root)}`,
		);
		return s;
	}
	return { home, root, db, state, cli, git, open, silent, prompt, log, gate };
}

const options = { timeout: 12000 };
test("trust, mode, Git and CLI gates apply before prompting", options, async (t) => {
	const { silent, open, home, cli, state, log } = fixture(t);
	for (const env of [{ TRUST: "no" }, { TRUST: "missing" }, { MODE: "rpc" }, { MODE: "print" }]) {
		await silent(undefined, env);
		await silent(undefined, env, "manual");
	}
	await silent(home);
	assert(!existsSync(state));
	rmSync(cli);
	await silent();
	const s = open();
	s.send("manual");
	await s.expect(/PATH/);
	await s.end();
	assert(!existsSync(log));
});

test("canonical root, dismissal, reload, trust revocation, decline and manual retry", options, async (t) => {
	const { prompt, silent, root, home, db, log, state } = fixture(t);
	const alias = join(home, "alias");
	symlinkSync(root, alias);
	const a = await prompt(alias);
	a.send("dismiss");
	a.send("reload");
	assert.equal((await a.end()).length, 1);
	const b = await prompt();
	b.send("revoke");
	await b.end();
	const c = await prompt();
	c.send("Don't ask again");
	await c.end();
	await silent();
	assert(!existsSync(log));
	const d = await prompt(undefined, {}, "manual");
	d.send("Index");
	await d.expect(/indexed/);
	await d.end();
	assert(existsSync(db));
	assert.equal(statSync(state).mode & 0o777, 0o700);
	for (const name of readdirSync(state)) assert.equal(statSync(join(state, name)).mode & 0o077, 0);
	rmSync(state, { recursive: true });
	await silent();
	assert(!existsSync(state));
	assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
});

test(
	"prompt lock releases on crash; live CLI retains lock after reload, exit and supervisor death",
	options,
	async (t) => {
		const { prompt, silent, open, log, gate, db } = fixture(t);
		const first = await prompt();
		await silent();
		first.child.kill("SIGKILL");
		await first.closed;
		const a = await prompt(undefined, { JOB: "hold" });
		a.send("Index");
		await waitFor(() => existsSync(log));
		const [, pid] = readFileSync(log, "utf8").trim().split(" ").map(Number);
		a.send("reload");
		a.send("manual");
		await a.expect(/in progress/);
		a.send("quit");
		await a.closed;
		process.kill(pid, "SIGKILL");
		await silent();
		const b = open();
		b.send("manual");
		await b.expect(/in progress/);
		await b.end();
		writeFileSync(gate, "");
		await waitFor(() => existsSync(db));
		assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
	},
);

test(
	"missing DB, nonzero exit and partial index suppress startup; manual retry never overwrites",
	options,
	async (t) => {
		const { prompt, silent, open, db, log } = fixture(t);
		for (const JOB of ["empty", "interrupt", "fail", "partial"]) {
			const s = await prompt(undefined, { JOB }, JOB === "empty" ? "start" : "manual");
			s.send("Index");
			await s.expect(/failed/);
			await s.end();
			await silent();
		}
		const d = open();
		d.send("manual");
		await d.expect(/codegraph status/);
		await d.end();
		assert.equal(readFileSync(db, "utf8"), "stub\n");
		assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 4);
	},
);

test("database or symlink created during prompt prevents launch", options, async (t) => {
	const { prompt, db, log, root, home } = fixture(t);
	const s = await prompt();
	mkdirSync(join(root, ".codegraph"));
	writeFileSync(db, "external");
	s.send("Index");
	await s.expect(/codegraph status/);
	await s.end();
	assert.equal(readFileSync(db, "utf8"), "external");
	rmSync(join(root, ".codegraph"), { recursive: true });
	const b = await prompt();
	symlinkSync(home, join(root, ".codegraph"));
	b.send("Index");
	await b.expect(/symlink/);
	await b.end();
	assert(!existsSync(log));
});

test("linked checkout has independent decision and index", options, async (t) => {
	const { prompt, silent, git, home, db } = fixture(t);
	const main = await prompt();
	main.send("Don't ask again");
	await main.end();
	const linked = join(home, "linked");
	git("worktree", "add", "-q", "--orphan", "-b", "other", linked);
	const s = await prompt(linked);
	s.send("Index");
	await s.expect(/indexed/);
	await s.end();
	assert(existsSync(join(linked, ".codegraph/codegraph.db")));
	assert(!existsSync(db));
	await silent();
});
