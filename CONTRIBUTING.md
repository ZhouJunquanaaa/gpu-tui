# Contributing

Issues and pull requests are welcome. This is a small, dependency-free project,
so the workflow is intentionally simple.

## Local development

```bash
git clone https://github.com/ZhouJunquanaaa/gpu-tui.git
cd gpu-tui
npm test
node bin/gpu-tui.js
```

There is no build step and there are no runtime dependencies.

## Tests

Tests use the Node.js built-in test runner and fake `nvidia-smi` scripts, so they
run on any machine, with or without a GPU:

```bash
npm test
```

## Style

- CommonJS, Node.js 18+.
- Keep runtime dependencies at zero.
- Keep the rendering logic deterministic and covered by tests.
- Update the README when user-facing behavior changes.

## Releasing

1. Bump the version with `npm version patch` (or minor / major).
2. Push the commit and the tag: `git push && git push --tags`.
3. The `Publish` workflow publishes to npm when a `v*` tag is pushed.
   It needs an `NPM_TOKEN` repository secret.
