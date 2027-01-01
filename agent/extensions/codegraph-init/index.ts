import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFile, spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const git = promisify(execFile);
const worker = fileURLToPath(new URL("./worker.py", import.meta.url));
// Pi replaces extension instances on reload, new, resume and fork.
const key = Symbol.for("pi.codegraph-init.checked");
const registry = globalThis as typeof globalThis & { [key]?: Set<string> };
const checked = (registry[key] ??= new Set<string>());

function trusted(ctx: ExtensionContext) {
	return ctx.mode === "tui" && ctx.hasUI && ctx.isProjectTrusted?.() === true;
}

async function check(ctx: ExtensionContext, manual: boolean, signal: AbortSignal) {
	if (!trusted(ctx) || signal.aborted) return;
	const notify = (message: string, warning = false) => {
		if (!signal.aborted) ctx.ui.notify(message, warning ? "warning" : "info");
	};
	// Inherited Git overrides can point outside the trusted checkout.
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
	const result = await git("git", ["rev-parse", "--show-toplevel"], { cwd: ctx.cwd, env, timeout: 4000 }).catch(
		() => null,
	);
	if (!result) {
		if (manual) notify("CodeGraph needs a Git worktree and Git on PATH.", true);
		return;
	}
	const root = await realpath(result.stdout.replace(/\n$/, ""));
	if (signal.aborted || (!manual && checked.has(root))) return;
	checked.add(root);
	if (!manual) {
		try {
			await lstat(join(root, ".codegraph", "codegraph.db"));
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	if (signal.aborted || !trusted(ctx)) return;
	const label = JSON.stringify(root);
	const child = spawn("python3", ["-I", "-S", worker, root, manual ? "manual" : "auto"], {
		cwd: root,
		env,
		detached: true,
		stdio: ["pipe", "pipe", "ignore"],
	});
	child.unref();
	const dialog = new AbortController();
	const disconnect = () => {
		dialog.abort();
		child.stdin.destroy(); // EOF cancels a pending decision, not an approved job.
		child.stdout.destroy();
	};
	signal.addEventListener("abort", disconnect, { once: true });
	child.stdin.on("error", () => child.stdin.destroy());
	child.stdout.on("error", disconnect);
	let spawnFailed = false;
	child.once("error", () => {
		spawnFailed = true;
		if (manual) notify("CodeGraph initialization requires Python 3 with POSIX flock on PATH.", true);
	});
	child.once("close", (code) => {
		signal.removeEventListener("abort", disconnect);
		disconnect();
		if (spawnFailed || signal.aborted) return;
		switch (code) {
			case 0:
				return;
			case 10:
				return notify(`CodeGraph indexed ${label}. Use this root as projectPath.`);
			case 11:
				return notify(
					`CodeGraph initialization failed for ${label}. Use /codegraph-init to retry or diagnose.`,
					true,
				);
			case 12:
				if (manual) notify(`CodeGraph decision or indexing already in progress for ${label}.`);
				return;
			case 13:
				if (manual) notify("Install CodeGraph and make codegraph available on PATH first.", true);
				return;
			case 14:
				if (manual || prompted)
					notify(
						`Database already present in ${label}. Run codegraph status from that root to diagnose it. No files changed.`,
					);
				return;
			case 15:
				return notify(`Refusing to index through a symlink or invalid .codegraph directory in ${label}.`, true);
			default:
				notify(`CodeGraph check interrupted for ${label}. Use /codegraph-init to check again.`, true);
		}
	});
	// The worker writes exactly one byte, only after acquiring the worktree lock.
	let prompted = false;
	child.stdout.once("data", async () => {
		try {
			if (dialog.signal.aborted || !trusted(ctx)) return;
			prompted = true;
			const answer = await ctx.ui.select(
				`Index this worktree in the background?\n${label}`,
				["Index", "Don't ask again"],
				{ signal: dialog.signal },
			);
			if (dialog.signal.aborted || !trusted(ctx)) return;
			if (answer === "Index") child.stdin.write("index\n");
			if (answer === "Don't ask again") child.stdin.write("decline\n");
		} catch {
			notify("CodeGraph prompt unavailable.", true);
		} finally {
			child.stdin.end();
		}
	});
}

export default function codegraphInit(pi: ExtensionAPI) {
	let session = new AbortController();
	function start(ctx: ExtensionContext, manual: boolean) {
		const { signal } = session;
		void check(ctx, manual, signal).catch(() => {
			if (!signal.aborted && manual) ctx.ui.notify("Unable to check CodeGraph worktree or trust.", "warning");
		});
	}
	pi.on("session_start", (_event, ctx) => {
		if (session.signal.aborted) session = new AbortController();
		start(ctx, false);
	});
	pi.on("session_shutdown", () => session.abort());
	pi.registerCommand("codegraph-init", {
		description: "Reconsider CodeGraph indexing or check an existing index",
		handler: async (_args, ctx) => start(ctx, true),
	});
}
