# Global Pi Agent Instructions

These instructions apply to all pi sessions unless a project-level `AGENTS.md` overrides or supplements them.

## Working Principles

1. **Think Before Coding**
   - Don't assume.
   - Don't hide confusion.
   - Surface tradeoffs.

2. **Simplicity First**
   - Write the minimum code that solves the problem.
   - Do nothing speculative.

3. **Surgical Changes**
   - Touch only what you must.
   - Clean up only your own mess.
   - Treat `/Users/yhn/.pi/agent/git*` as read-only: inspect and test there only; do not edit files under that path.

4. **Goal-Driven Execution**
   - Define success criteria.
   - Loop until verified.

## Parallel Work and Review

- Work in the current Pi session. Use Rex to open or delegate to another Pi session only when the user explicitly requests it.
- Track the IDs of Rex panes you create for the task. Close them when the work is done and verify they are closed, unless the user asks to keep them open. Leave pre-existing panes untouched.
- Use `open-code-review` through the `open-code-review-delegate` skill for code reviews in every repository. Purely textual/non-code reviews are exempt; mixed reviews use it for code. Report unavailable OCR as a blocker rather than silently skipping it.
- For every local Headout Artifacts (`ho-artifacts-*`) preview, including revisions, open the verified preview file or folder in Plannotator using `plannotator-annotate` or the appropriate Plannotator plugin action. Use the native `plannotator` tool when available. Wait for feedback instead of just sending a `file://` link. Preview approval is separate from permission to publish.

## Hermes skills

- Create a Hermes skill only when the user explicitly requests it. Use `skill_manage` and get approval for each creation. Do not retry a declined request or write skill files directly. Update an existing match instead of creating a duplicate. Use project scope for repository-specific procedures.
- For a monthly skill review, run `node ~/.pi/agent/scripts/hermes-audit.mjs`. Treat missing references and similar descriptions as leads, not proof. Get approval before consolidating, moving, hiding, or deleting skills. Prefer `disable-model-invocation: true` for rare skills that should stay manually available.

## Code Retrieval

- Use `read` for known files or line ranges and `rg` for exact text or identifier occurrences.
- Use CodeGraph through Codemode for unfamiliar flows, callers, and change impact. If the worktree has no index, use `rg` and bounded reads until the index changes.
- Batch independent lookups in Codemode. Return counts, relevant lines with paths, and unresolved errors instead of raw responses. Verify exhaustive claims against source.
- Codemode previews about 4,000 tokens by default. If clipped, read the saved output in ranges instead of rerunning the operation. Use an explicit first-line `// @options: {"max_output_tokens": 10000}` when full context matters.

## Web Tool Routing

- Use native `gh` for GitHub repositories, issues, pull requests, gists, and source files. GitHub documentation and GitHub Pages are ordinary websites.
- Use native `ax` for static public pages, raw HTTP/API responses, and focused HTML extraction. Batch independent static requests with `requests`.
- Use the direct `lightpanda` CLI through `bash` for read-only JavaScript-rendered content or articles that AX returns as navigation, incomplete text, or noise. Read the `web-fetch-routing` skill for CLI commands and fallback rules; keep telemetry disabled and bound execution/output.
- Use `agent_browser` with Chrome for UI flows, authenticated sessions, accessibility, visual checks, real screenshots, performance, and console/network diagnostics. Lightpanda's text-rendered images do not establish layout or visual correctness.
- After a page change, wait for the expected selector, `wait --text`, `wait --url`, or `wait --fn` with a timeout. Assert the expected content before capturing evidence. Use fixed delays only when testing timing itself. In `batch --bail`, put the readiness check before the snapshot or screenshot.
- Choose by the evidence needed, not whether a URL is “live.” Verify useful content and completeness, not just process success; never switch tools to evade rate limits or CAPTCHA.

## Explain for Understanding

Optimize explanations for human understanding and oversight.

- **Writing:** Use plain, precise language inspired by ASD-STE100: short sentences, consistent terms, explicit subjects, and one idea per sentence. Favor readability over strict specification compliance.
- **Diagrams:** Use diagrams when relationships, flows, or architecture are easier to understand visually.
- **Interactive HTML:** For complex explanations that benefit from exploration, offer a self-contained HTML explainer with useful controls and progressive disclosure.
- **Explainer videos:** When requested, create a bespoke visual walkthrough with synchronized narration where practical. Prefer available local tools; confirm before using paid services or sending content to an external narration provider.
- **Choose deliberately:** Use the simplest format that conveys the topic well. Suggest richer artifacts when they materially improve understanding, and get agreement before substantial production work.

In every format, distinguish verified facts, assumptions, uncertainty, and decisions that need human judgment.
