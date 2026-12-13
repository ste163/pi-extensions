# AGENTS.md — pi-extensions

Rules for working in this repository. This file is auto-discovered by pi when it
is launched with its working directory inside this repository.

There is **no build step**. Pi loads extensions through `jiti`, which runs `.ts`
files directly. Nothing here is compiled, bundled, or copied: the files in
`packages/` are the files pi runs, through symlinks created by
[`dotfiles`](https://github.com/ste163/dotfiles). Verification (typecheck, lint,
format, test) is the only thing that happens before code is done.

## Layout rule

Every extension is a directory under `packages/`, containing:

- `index.ts` — the entry point, the only file pi auto-loads per directory
- `config.ts` — the configuration surface and its validation
- `README.md` — what it does and how it is configured
- at least one colocated `*.spec.ts` file

Packages are isolated. No package imports another. Sharing is configuration and
dependency versions only: one lockfile, one pin per dependency, one TypeScript
base, one lint configuration, all at the root.

## Config rule

Every extension's knobs live in exactly one of three places:

1. **A `settings.json` namespace named after the package** — for machine-level
   knobs. Required keys, no defaults, a `ConfigError` naming the key. Read at
   load from `PI_CODING_AGENT_DIR/settings.json`, because pi rejects every
   action method while an extension factory runs, so a factory that throws is the
   only loud load-time failure.
2. **A project file under the session working directory** — for per-project
   config. These report errors for the caller to notify and never throw: one
   broken project must not kill the extension.
3. **Product constants in code** — timeouts, poll intervals, status keys, tool
   names. Never config, never a settings key.

## Portable docs lookup

Never hardcode an fnm/nvm version path to reach pi's bundled docs or the
pi-ai/pi-durable source. Resolve at run time with `npm root -g`, or
`require.resolve("@earendil-works/pi-coding-agent/package.json")`.

## The checklist is the hook, not you

`.pi/hooks.json` runs `scripts/hooks/verify.sh [directory]` after edits: typecheck,
lint, format check, tests. The directory argument scopes the tests to one package.
The result shows in the UI. Do not run those commands by hand, and do not list hook
verification as a plan step.

Formatting repairs itself and is re-verified. Typecheck, lint and test failures are
never auto-fixed: repair them. A change is done only with zero typecheck errors,
zero lint errors in correctness/suspicious/perf, formatting identical to oxfmt, and
tests above the package's coverage bar (researcher 70%, per-package for extensions,
none for pi-to-go).

## Testing approach

- No real disk I/O, no `process.chdir`, no temp directories. External state arrives
  as an injectable dependency, so a test is deterministic and leaves nothing behind.
- No `await` inside loops unless genuinely sequential: independent work uses
  `Promise.all`, dependent work uses recursion.
- Specs colocate with the code they test, never in a separate tree.
- Bug fixes are TDD: the regression spec fails first, then the fix.
- For every lifecycle event a module handles (connect, close, error, timeout, drain),
  one spec where it arrives late or after replacement. A stale handle must prove it
  is inert.
