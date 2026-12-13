# pi-extensions

pi extensions and durable agents, in one workspace. No build step: pi loads the
TypeScript files directly, so the files here are the files pi runs.

## Layout

```text
packages/<name>/       one extension per package, isolated from the others
pi-durable/            durable agents, outside the packages workspace
scripts/hooks/         the verification script
```

Each package owns its entry point (`index.ts`), its configuration surface, its
README, and its colocated `*.spec.ts` files. No package imports another.

Sharing is configuration and dependency versions, not code: one `package.json`
with one pin per dependency, one `tsconfig.json`, one lint configuration, one
lockfile.

## Commands

```sh
npm install
npm run typecheck
npm run lint
npm run format
npm run format:check
npm test
npm run e2e:pi-to-go        # pi-to-go's end-to-end driver, needs the model provider
```

Verify one package, including its tests only:

```sh
bash scripts/hooks/verify.sh pi-to-go
```

## Installing into pi

[`dotfiles`](https://github.com/ste163/dotfiles) owns the symlinks; this repository
holds only the code.
`install.sh` there links `.pi/extensions/<name>` to
`packages/<name>`, reading `PI_EXTENSIONS_DIR` (default
`$HOME/Github/pi-extensions`).

## Adding a package

Create `packages/<name>/` with `index.ts`, `config.ts`, `README.md`, and at least
one `*.spec.ts`. Nothing else is required: the workspace picks it up.
