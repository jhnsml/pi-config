# Portless tool for Pi

This user-level extension adds the `portless` tool to every Pi project. It uses the Homebrew installation. It does not require an npm global for each fnm Node version.

## Set up

1. Install Portless once, if needed:

   ```sh
   brew install portless
   ```

2. Start the shared proxy from an interactive terminal:

   ```sh
   portless proxy start
   ```

   Complete any sudo and certificate trust prompts yourself. The tool requires a running proxy; it does not initialize certificate trust or install an OS service.

3. Run `/reload` in each existing Pi session, or start a new session.

4. Ask Pi: “Start this project with Portless using the name myapp.”

## Tool operations

```js
portless({ action: "status" })
portless({ action: "start", name: "myapp" })
portless({ action: "start", name: "api.myapp", command: ["pnpm", "dev"] })
portless({ action: "logs", id: "<id from start or status>" })
portless({ action: "stop", id: "<id from start or status>" })
```

These are model tool calls, not shell commands. `cwd` defaults to Pi's current directory. Omit `command` to run the package's configured Portless script, or `dev` by default. For a monorepo, choose one app directory per start operation.

Portless adds branch prefixes in linked worktrees. For example, the base name `myapp` becomes `fix-ui.myapp.localhost` on the linked branch `fix-ui`.

The tool launches Portless with `/opt/homebrew/opt/node/bin/node` (or the equivalent `/usr/local` path). Project commands use fnm's selected version from the nearest `.node-version` or `.nvmrc`. That version must already be installed. Without a version file, commands inherit the Pi process's PATH. fnm resolves the project PATH before the server starts; it does not wrap the long-running Portless process.

## Lifecycle and limits

- Only servers started by the current Pi extension runtime can be stopped with this tool. Other sessions' routes remain visible in `status`.
- Managed servers stop on normal quit, reload, or session replacement. The shared proxy stays running. Forced process termination can bypass cleanup.
- Route conflicts fail instead of killing an existing server. The tool never passes `--force`.
- Startup waits up to 30 seconds by default (`waitSeconds`: 1–120). `ready: true` means the local proxy returned HTTP 2xx, 3xx, 401, or 403 at `/`. It does not prove application correctness or certificate trust. Apps that return 404 or 5xx at `/` remain unverified.
- `ready: false` leaves the process managed. Read its logs before retrying. Cancellation during startup stops the owned process.
- The tool disables inherited Tailscale/ngrok sharing and refuses detected LAN-mode proxies. It does not edit project scripts.
- Automatic hosts-file synchronization is disabled for tool-started apps. If Safari cannot resolve a URL, run `portless hosts sync` yourself after the app starts.
- Logs can contain secrets. Private log files under `~/.pi/agent/portless-logs/` keep the first 5 MiB per process. `logs` returns the latest approximately 24 KiB from memory. Old log files are not deleted automatically.
- Tested against Portless 0.15.8. Startup announcement and health detection depend on its CLI output.

## Verify

From `~/.pi`, run:

```sh
node --test agent/extensions/portless/manager.test.mjs
```

The integration tests require Homebrew Portless, fnm, an installed Node 24, and Git. They use temporary repositories, a separate Portless state directory, and an unprivileged HTTP proxy. They stop their own proxy and servers without changing your normal proxy, certificate trust, or hosts file.
