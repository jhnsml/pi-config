# pi-config

Opinionated, version-controlled configuration for [Pi](https://pi.dev). The repository contains portable configuration and extension manifests; credentials, sessions, memory stores, logs, caches, and downloaded artifacts stay local.

This is a starter configuration, not a zero-dependency preset. Review `agent/settings.json` and `agent/mcp.json` before adopting it: the selected models, editor, MCP servers, and optional extensions reflect this setup.

## Layout

- `agent/AGENTS.md` — global agent instructions.
- `agent/settings.json` — Pi preferences, model defaults, and pinned packages.
- `agent/mcp.json` — lazy MCP servers and host-config imports; credentials use environment variables.
- `agent/plannotator.json` and `agent/hermes-memory-config.json` — extension-specific settings.
- `agent/extensions/guardrails.json` — shared safety policy.
- `agent/npm/package.json` and `package-lock.json` — reproducible npm package installation; `node_modules` is excluded.

There is intentionally no `agent/models.json`. Pi already provides the enabled OpenAI Codex and OpenCode Go model catalogs. Add `models.json` only for a custom provider, proxy, local model server, or built-in model override.

Global skills are loaded from `~/.agents/skills`, which is a separate prerequisite and is not copied by this repository.

## Install on a new machine

1. Install Pi, Node.js/npm, the [`ax` CLI](https://github.com/yusukebe/ax/releases) v0.1.23 or newer, and [Lightpanda](https://github.com/lightpanda-io/browser). On macOS, install stable Lightpanda with `brew install lightpanda-io/browser/lightpanda`. Pi uses Lightpanda's CLI directly for read-only rendered content; Chrome remains available for UI and visual testing. See [Web Tool Routing](agent/AGENTS.md#web-tool-routing).
2. Clone this repository to `~/.pi`. If `~/.pi` already exists, back it up and merge the reviewed files instead of overwriting it.
3. Optional: Install [Rex](https://www.superlogical.com/rex/docs/installation) for tabs and panes. To let Pi manage Rex panes and read their output, install the [Rex skill](https://www.superlogical.com/rex/docs/automate/agent-skill):

   ```bash
   rex skill setup --agent pi
   ```
4. Install the locked npm dependencies:

   ```bash
   npm install --prefix ~/.pi/agent/npm --legacy-peer-deps
   ```

   Pi can also install the packages listed in `agent/settings.json` on startup after the configuration is trusted.
5. Authenticate the configured providers. The default requires ChatGPT/Codex login; the OpenCode Go entries require its provider credential.
6. Set any MCP credentials you intend to use: `OAK_TOKEN`, `DELPHI_API_KEY`, and `STITCH_API_KEY`. Remove unavailable servers and unnecessary compatibility imports from `agent/mcp.json`.
7. Install the skills you want under `~/.agents/skills`. Pi discovers them automatically. The exclusions in `agent/settings.json` keep Coralogix skills out of the default prompt.
8. Run `pi` from your project directory in a Rex tab or another terminal.

## Local maintenance

- **Hermes:** New `skill_manage` creations require approval in the interactive terminal. Other session modes block creation. Existing skill discovery, updates, and persistent memory stay enabled. Run `node ~/.pi/agent/scripts/hermes-audit.mjs` with Node.js 24.2 or later for a monthly review. The script reads local session logs and global Hermes skill metadata. It prints skill names and counts, not session text. It doesn't change skills or run on startup. A reference means a literal path in a tool call or a global `skill_manage` view, not a confirmed invocation. Review the candidates before merging or hiding anything.
- **Codemode:** Run `/codemode-stats` to see text preview sizes since session start or reload. The extension flags previews at 12 KiB and suggests filtering at 24 KiB. It excludes images, headers and saved files. These are UTF-8 bytes, not token counts. The existing preview limit still applies.
- **CodeGraph:** In a trusted interactive Git worktree, choose **Index** to initialize a missing index in the background or **Don't ask again** to remember a decline. Dismiss the prompt to skip this time. Use `/codegraph-init` to reconsider or diagnose. This requires Git, Python 3 with POSIX file locking, and the CodeGraph CLI. Decisions and locks stay under `~/.pi/agent/codegraph-init/`. CodeGraph handles synchronization; Pi does not schedule sync jobs.

### Consolidate Hermes memories

Run `/reload` after installing the extension. In the interactive terminal, start with `/memory-consolidate-all --dry-run` to list character counts and budgets. This inventory makes no model calls or backups. Combine `--dry-run` with any of these selections:

| Command | Nonempty stores selected |
| --- | --- |
| `/memory-consolidate-all` | Global notes, user preferences, failures, and every project |
| `/memory-consolidate-all --global` | Global notes, user preferences, and failures |
| `/memory-consolidate-all --project payload` | The exact `payload` project only |
| `/memory-consolidate-all --over-budget` | Only stores over their configured character goal |

Confirm the displayed model and selection before sending data. The command saves the selected Markdown sources under `~/.pi/agent/consolidation-backups/run-*/` and requests one proposal per store. It uses the installed Hermes direct transport and exact model override, without falling back to the session model. It does not process skills or session transcripts.

Review the combined changes in Plannotator. **Approve applies the whole proposal.** Dismiss or submit feedback to leave memories unchanged. Changed files invalidate the review. Writes are atomic per store, not across stores: on failure, check the reported store and the backup manifest before retrying. After writes, run `/memory-sync-markdown` and then `/reload`. Keep backups private: the numbered files contain original memories and `review.md` contains proposed edits. Delete the run directory when you no longer need it.

This command uses internal APIs from the local `pi-hermes-memory` npm installation. After upgrading Hermes, run `node --test agent/extensions/memory-consolidate-all/index.test.mjs` before applying real changes. Set `PI_SDK` to Pi's `dist/index.js` if the SDK is installed elsewhere.

## Machine-specific choices

- `externalEditor` is `zed --wait`; change or remove it if Zed is unavailable.
- Local voice transcription uses the regenerable `parakeet-v3` download.
- `paper` expects a local MCP server at `127.0.0.1:29979`.
- Git packages are pinned to commits for reproducible installs. Update those refs deliberately.

## Deliberately excluded

See `.gitignore`. Important exclusions include:

- credentials and provider state: `agent/auth.json`, `agent/models-store.json`;
- sessions, memory, usage data, logs, SQLite databases, and interview state;
- trust decisions, MCP cache/onboarding state, and migration backups;
- `node_modules`, Pi-managed Git checkouts, and downloaded voice models.

Never commit `agent/auth.json` or replace environment references in `agent/mcp.json` with literal tokens.
