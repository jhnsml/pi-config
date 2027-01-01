// Opt in with `node smoke.mjs`. Uses the installed CLI, never Pi's MCP connection.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import register from "./index.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "cg-smoke-")));
const cwd = join(home, "repo");
mkdirSync(cwd);
for (const name of Object.keys(process.env)) if (/^(GIT_|CODEGRAPH_|XDG_)/.test(name)) delete process.env[name];
Object.assign(process.env, {
	HOME: home,
	CODEGRAPH_NO_DOWNLOAD: "1",
	CODEGRAPH_TELEMETRY: "0",
	CODEGRAPH_MCP_TOOLS: "search",
});
const edit = (name) => writeFileSync(join(cwd, "sample.ts"), `export function ${name}() { return 42; }\n`);
let server;
async function connect() {
	server = spawn("codegraph", ["serve", "--mcp"], { cwd, stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
	let id = 0;
	async function rpc(method, params) {
		const message = { jsonrpc: "2.0", method, params };
		if (!method.startsWith("notifications/")) message.id = ++id;
		server.stdin.write(JSON.stringify(message) + "\n");
		if (!message.id) return;
		for (;;) {
			const { value, done } = await lines.next();
			assert(!done, "MCP closed");
			const response = JSON.parse(value);
			if (response.id === id) {
				assert(!response.error, JSON.stringify(response.error));
				return response.result;
			}
		}
	}
	await rpc("initialize", {
		protocolVersion: "2025-03-26",
		capabilities: {},
		clientInfo: { name: "smoke", version: "1" },
	});
	await rpc("notifications/initialized", {});
	return async () =>
		(await rpc("tools/call", { name: "codegraph_search", arguments: { query: "SmokeProbe", projectPath: cwd } }))
			.content[0].text;
}
async function stop() {
	if (server?.exitCode === null) {
		const closed = once(server, "close");
		server.stdin.end();
		await closed;
	}
}
async function expect(search, name) {
	for (let i = 0; i < 40; i++) {
		const text = await search();
		if (text.includes(name)) return console.log("Found", name);
		if (!i) console.log(text.slice(0, 300));
		await delay(250);
	}
	throw Error(`Missing ${name}`);
}
const deadline = setTimeout(() => {
	server?.kill();
	throw Error("Smoke timeout");
}, 60000);
try {
	execFileSync("git", ["init", "-q"], { cwd });
	edit("SmokeProbeFirst");
	const search = await connect();
	console.log("Pre-init:", (await search()).slice(0, 300));
	const events = {};
	register({ on: (name, fn) => (events[name] = fn), registerCommand() {} });
	const message = await new Promise((resolve) =>
		events.session_start(
			{},
			{
				cwd,
				mode: "tui",
				hasUI: true,
				isProjectTrusted: () => true,
				ui: { select: async () => "Index", notify: resolve },
			},
		),
	);
	assert.match(message, /indexed/);
	await expect(search, "SmokeProbeFirst");
	edit("SmokeProbeWatching");
	await expect(search, "SmokeProbeWatching");
	await stop();
	edit("SmokeProbeReconnected");
	await expect(await connect(), "SmokeProbeReconnected");
} finally {
	await stop();
	clearTimeout(deadline);
	rmSync(home, { recursive: true, force: true });
}
