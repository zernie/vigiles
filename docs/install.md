# Installing vigiles

One command, run in your repository:

```bash
npx vigiles init
```

Everything it writes lives **in your repository**, and you commit it. Nothing goes into your home directory, and nothing is installed per machine: a teammate, a fresh container or a CI job gets the skills and the hooks as soon as `npm install` (or your package manager's install) has run.

Want to see it first? `npx vigiles init --dry-run` prints every file it would create or change and writes nothing.

## What `init` writes

For every repository:

- **the dependency:** `vigiles` in `devDependencies`, added with your own package manager;
- **CI:** `.github/workflows/vigiles.yml`, the `lint` gate on every pull request;
- **the spec and a test:** see [Agent setup](agent-setup.md).

Then, for each harness it detects (or you name with `--harness`):

### Claude Code

| What       | Where                                                                               |
| ---------- | ----------------------------------------------------------------------------------- |
| the skills | `.claude/skills/<name>`, a relative symlink to `node_modules/vigiles/skills/<name>` |
| the hooks  | three hook rows in `.claude/settings.json`                                          |

| Row             | When                         | What it does                                                                                          |
| --------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `pre-edit`      | the agent edits a file       | refuses an edit to a compiled instruction file and points at its `.spec.ts`                           |
| `post-edit`     | after an edit                | recompiles a changed spec, regenerates types, nudges on untagged rule mentions and stale test results |
| `session-start` | a session starts or compacts | checks the compiled files; says so if vigiles is not installed                                        |

<details>
<summary>The rows as written in <code>.claude/settings.json</code></summary>

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/vigiles/dist/hook-entry.js claude-code pre-edit || true"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/vigiles/dist/hook-entry.js claude-code post-edit || true"
          }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "startup|compact",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/node_modules/vigiles/dist/hook-entry.js claude-code session-start || echo '…'"
          }
        ]
      }
    ]
  }
}
```

</details>

### Codex

| What       | Where                                                                               |
| ---------- | ----------------------------------------------------------------------------------- |
| the skills | `.agents/skills/<name>`, a relative symlink to `node_modules/vigiles/skills/<name>` |
| the hooks  | one `post-edit` row in `.codex/config.toml`, run after `apply_patch`                |

Codex gets no `pre-edit` row: it edits through `apply_patch`, so there is no edit to refuse beforehand. Its row finds the package from the git root (`"$(git rev-parse --show-toplevel)"`), since Codex has no project-directory variable.

## Package managers and repository layouts

`init` detects the package manager from the lockfile (npm when there is none) and runs that manager's own add command, so your lockfile stays the one you already use.

| Repository                              | What `init` does                                                                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm, pnpm, Yarn (node-modules), Bun     | adds the dependency with that manager; the rows point at `node_modules/vigiles`                                                                                                |
| a workspace root (pnpm, Yarn 1)         | adds it at the workspace root, as the manager requires                                                                                                                         |
| a package inside a monorepo             | the rows point at wherever the install landed, up to six folders above (for Codex, relative to the git root)                                                                   |
| no `package.json` (a Python or Go repo) | creates a private `package.json` that declares only vigiles                                                                                                                    |
| vigiles already declared                | leaves your version pin alone and does not install                                                                                                                             |
| **Yarn Plug'n'Play**                    | **refused**, before anything is written: the hooks run from `node_modules`. Set `nodeLinker: node-modules` in `.yarnrc.yml`, run `yarn install`, then `npx vigiles init` again |

If the install itself fails, everything else is still written, and `init` prints the exact command to retry with.

## Upgrading from an earlier install

Earlier versions installed vigiles as a Claude Code **plugin** on each machine and added a plugin declaration (`extraKnownMarketplaces` + `enabledPlugins`) to `.claude/settings.json`.

First upgrade the dependency itself with your package manager, because `npx vigiles` runs the version already installed in the repository, and `init` leaves an existing version pin alone:

```bash
npm install --save-dev vigiles@latest   # pnpm add -D · yarn add -D · bun add -d
npx vigiles init
```

Run on the new version, `init`:

- removes that declaration, since the rows now carry the hooks;
- writes the rows;
- if the plugin is still installed on your machine, prints the one command that removes it (`claude plugin uninstall vigiles@vigiles`), because otherwise every hook would run twice.

## Choosing less

| Flag                          | Effect                                          |
| ----------------------------- | ----------------------------------------------- |
| `--no-plugin`                 | no skill links and no hook rows                 |
| `--ci-only`                   | only the CI gate: nothing is installed          |
| `--harness=claude-code,codex` | which harnesses to set up (detected by default) |

## FAQ

**Can a hook row lock me out of my session?** No. A block is the harness's JSON decision, printed at exit code 0, so the trailing `|| true` cannot erase it. Anything else that goes wrong (vigiles not installed yet, an older vigiles, a crash) ends in `|| true`, and the session goes on. The `session-start` row prints one line naming the install command instead, so a missing install is visible rather than silent.

**Will `init` touch my own hooks?** No. It merges its rows into the file and recognises its own lines by exact match, so your hooks, including ones that look similar, stay as they are.

**What if I run `init` twice?** Nothing changes: every row and link it would write is already there.

**What if my settings file is broken?** If it is not valid JSON (or TOML for Codex), `init` leaves it untouched, writes no rows and says which file to fix.

**How do I remove vigiles?** Delete the skill links, the hook rows from your settings file, and `vigiles` from `devDependencies`. `eject` is not involved: it hands one compiled file back to you, and the install is not a property of any one file.

All flags: [CLI reference](cli.md). The spec, the test layer and re-running `init`: [Agent setup](agent-setup.md).
