# Reweave Workspace Rules

## Plugin versions

- Before shipping changes to the plugin, run `npm version patch --no-git-tag-version` for fixes and refinements or `npm version minor --no-git-tag-version` for new features. Choose once per delivery. Rebuilding identical files keeps the version.
- Commit `package.json`, `package-lock.json`, `manifest.json` and `versions.json` together. Run `npm run check:version` to verify them.
- Deployment stops if installed files differ under the same version. Check which build is installed before replacing it. Report the copied version and the version read from the running plugin separately.

## Local Build, Install, and Reload

- Whenever a task modifies plugin source (`src/**`), styles (`styles.css`), or plugin metadata (`manifest.json`), finish verification with `npm run typecheck` and `npm test`, then run `npm run deploy:local`.
- `npm run deploy:local` builds `main.js`, copies `manifest.json`, `main.js`, and `styles.css` into the configured local Obsidian vault (`.reweave-local.json`, `REWEAVE_VAULT`, or auto-detected vault), and triggers `plugin:reload` via the Obsidian CLI.
- Do not ask the user to manually run build/install commands after making plugin edits; run `npm run deploy:local` directly and report whether both the vault copy and Obsidian reload succeeded.
- Never commit `.reweave-local.json` or machine-specific vault paths into git.
