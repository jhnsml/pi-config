// Minimal Pi lifecycle in a separate process, with no model, settings or real UI.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import register from "../index.ts";

const send = (value) => console.log(JSON.stringify(value));
const input = createInterface({ input: process.stdin });
let trusted = process.env.TRUST === "yes";
const ctx = {
	cwd: process.cwd(),
	mode: process.env.MODE,
	hasUI: process.env.MODE !== "print",
	isProjectTrusted: process.env.TRUST === "missing" ? undefined : () => trusted,
	ui: {
		select(title, options, { signal }) {
			assert.deepEqual(options, ["Index", "Don't ask again"]);
			send(title);
			return new Promise((resolve) => {
				answer = resolve;
				signal.addEventListener("abort", () => resolve(undefined));
			});
		},
		notify: send,
	},
};
let events, command, answer;
function load() {
	events = {};
	register({
		on(name, fn) {
			events[name] = fn;
		},
		registerCommand(name, spec) {
			assert.equal(name, "codegraph-init");
			command = spec.handler;
		},
	});
}
load();
input.on("line", (line) => {
	switch (line) {
		case "reload":
			events.session_shutdown({ reason: "reload" });
			load();
			break;
		case "manual":
			void command("", ctx);
			return;
		case "revoke":
			trusted = false;
			answer("Index");
			return;
		case "start":
			break;
		case "quit":
			events.session_shutdown({ reason: "quit" });
			process.exit(0);
			break;
		default:
			answer(line);
			return;
	}
	assert.equal(events.session_start({}, ctx), undefined, "startup must not wait for UI or indexing");
});
