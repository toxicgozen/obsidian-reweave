# Reweave Workspace Rules

## Local Build, Install, and Reload

- Whenever a task modifies plugin source (`src/**`), styles (`styles.css`), or plugin metadata (`manifest.json`), finish verification with `npm run typecheck` and `npm test`, then run `npm run deploy:local`.
- `npm run deploy:local` builds `main.js`, copies `manifest.json`, `main.js`, and `styles.css` into the configured local Obsidian vault (`.reweave-local.json`, `REWEAVE_VAULT`, or auto-detected vault), and triggers `plugin:reload` via the Obsidian CLI.
- Do not ask the user to manually run build/install commands after making plugin edits; run `npm run deploy:local` directly and report whether both the vault copy and Obsidian reload succeeded.
- Never commit `.reweave-local.json` or machine-specific vault paths into git.
