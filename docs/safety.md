# Safety — vigiles runs untrusted code, and a real model that decides

> **Status.** Shipped and tested: host **confinement** (the srt sandbox and egress
> proxy — see [`sandboxing.md`](sandboxing.md)), the eval-tier **`interceptTools`**
> side-effect prevention, and the account of what vigiles sends over the network
> ([below](#does-vigiles-send-my-code-anywhere)). Still settling: the authoring-side
> safety model (the `purity` floor and the **parked** `effect()` sub-region) — read
> those parts as design intent, not a finished guarantee.

**Testing a harness means executing other people's code with your privileges** — and, at the eval tier, letting a real model decide which tools to call. Both are deliberate (that's the point: test what actually ships), and both are risks. This is the honest, end-to-end account of what vigiles protects, what it doesn't, and the one rule that makes it safe by default.

For the deep mechanics of host confinement, see [`sandboxing.md`](sandboxing.md). This doc is the front door that ties the whole model together — including the part `sandboxing.md` doesn't cover: preventing a **real model's tool side effects** during an eval.

## Does vigiles send my code anywhere?

The first question in a private monorepo, and it deserves a direct answer rather
than an inference from the confinement sections below. Those answer "how do I
safely run code I am TESTING"; this answers "what does the tool itself transmit".

| What you run                                | What leaves your machine                                                                                                                                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vigiles lint`                              | **Nothing.** Reads files, resolves rule names against the linter configs and binaries already installed locally.                                                                                            |
| `vigiles audit` (default)                   | **Nothing.** A deterministic read — see [Audit is side-effect free](#the-one-rule-safe-by-default-never-silently-unconfined).                                                                               |
| `vigiles audit` + measure consent           | Starts **your own** MCP servers, and spends **your own** model quota. Both are opt-in, asked once at a TTY, and never taken headlessly.                                                                     |
| `vigiles test` (unit / deterministic tiers) | **Nothing.** No model, no key — the mock is co-launched locally.                                                                                                                                            |
| `vigiles eval`                              | Drives **your own** `claude` CLI, so your content reaches Anthropic exactly as it does when you use Claude Code yourself — under your session, your terms, your subscription. No third party is introduced. |

There is **no telemetry, no analytics, no usage reporting, and no license or
version check** — verified by construction, not by policy: vigiles ships no HTTP
client. Its runtime dependencies are:

- **parsers and matchers** — `@ast-grep/napi`, `@vscode/tree-sitter-wasm`,
  `@iarna/toml`, `js-yaml`, `markdown-it`, `mvdan-sh`, `glob`, `minimatch`,
  `cosmiconfig`, `ci-info`, `typescript`;
- **libraries for its own code** — `effect`, `remeda`, `ts-essentials`, `zod`,
  and `pako` (compression, used to compare texts for near-duplicates);
- **process runners** — `tinyexec`, and `nypm`, which `init` uses to run **your
  own** package manager when it installs the devDependency.

None of them is an HTTP client. The only `fetch` in the shipped source is the
egress probe an eval run in a container sends **from inside that container**
before its first trial, to check that the harness can reach the network it
needs; `audit` and `lint` never reach it.
Where a command does use the network, it is through your own tools: `init`'s
install step runs your package manager, and `audit --compare` may `git fetch`
the base commit from your own remote.

The practical consequence: the free tier is usable inside an air-gapped or
egress-restricted network, and nothing you scan is ever sent to _us_, because
there is no _us_ to send it to — there is no service, only a CLI on your machine.

## Two distinct risks → two distinct mechanisms

| Risk                  | What can go wrong                                                                               | The mechanism                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Foreign code**      | A hook / plugin / skill you test runs with your privileges — it can read, write, phone home.    | **Confinement** — srt (Seatbelt / bubblewrap): no egress, read-only `/`, built env. |
| **A model's actions** | At the eval tier a _real_ model can **decide** to `git push`, hit a paid API, spawn a subagent. | **Interception** — a `PreToolUse` hook **denies** the matched call before it runs.  |

These compose. An eval of an untrusted plugin gets **both** — the plugin code is confined, and the model's tool calls are intercepted.

## Running is itself a side effect — ephemerality (orthogonal to trust)

**Confinement answers "can this code touch my host?" — but that's only half the question.** The second, independent question is: does _running_ it change my state? A skill or agent is model-driven. Even a plugin _you wrote_, the model decides the actions — nondeterministically. "I trust the code" ≠ "running it is safe to do in my real working tree."

Two orthogonal questions govern this, not one:

| Question                                                | Governed by                                                               | Mechanism                                 |
| ------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| **Host protection** — can it read my secrets/escape?    | **provenance** (yours → direct, foreign → confined)                       | srt: Seatbelt (macOS), bubblewrap (Linux) |
| **State protection** — does running it mutate my world? | **always ephemeral** (trust is irrelevant — the _model_ chose the action) | disposable env + interception             |

**Provenance lets you skip confinement. It does not let you skip ephemerality.** Side effects sort by reversibility, which decides the layer:

| Side effect            | Example                     | Layer                                             | Cross-platform?                                 |
| ---------------------- | --------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Local, reversible      | file edit, local commit     | **ephemeral CWD** (discard the temp dir)          | ✅ done (`mkdtemp` per run)                     |
| Local, escapes CWD     | write `~/.gitconfig`, `~/…` | **ephemeral HOME + scrubbed env**                 | ✅ cheap — **gap on the direct path today**     |
| External via network   | `git push`, paid API, exfil | **deny-all / allowlist net** (srt + egress proxy) | ✅ macOS and Linux (per request, via the proxy) |
| Irreversible, specific | push to prod, charge a card | **`interceptTools` deny / `{ max: 0 }` assert**   | ✅ harness-layer                                |

**The last row is why ephemerality alone isn't enough.** You can throw away a temp dir. You **can't un-push or un-charge** — those escape any box and need interception or a network wall.

**Where vigiles is today:** every run already executes in a fresh `mkdtemp` temp dir (`cwd`), so local file writes are contained and discarded. But the **direct/non-confined path inherits the real `$HOME` and environment** (`eval.ts`: `env: { ...process.env }`), so a model-driven `git push` / write to `~` still escapes. Closing it requires an **ephemeral run environment** (throwaway HOME + scrubbed env) for every model-driven run, trusted or not — with one nuance: a real-model eval still needs the harness's _own_ auth (`~/.claude` / `ANTHROPIC_API_KEY`), so it's "fresh HOME with **only** the harness credential injected," not a blanket wipe. **Status: shipped, and a choice you must make.** `runEval` requires `env`: `{ kind: "local", inherit: "none" }` (a throwaway HOME, optionally seeded with `home: { kind: "files", files }`) or `{ kind: "local", inherit: "all", reason }` (your real HOME; the reason is printed with the report). There is no default, because each is wrong silently in one case: inheriting measures your machine, and an ephemeral run fails if your credential is not where the harness expects it — loudly, on trial 1, so it is the one to try first. The pure pieces (`scrubbedRunEnv` / `withoutSessionIdentity` in `src/core/run-env.ts`, `ephemeralRunEnv` / `seedEphemeralHome` in `eval.ts`) and the scrubbed-env wiring are unit-tested (`src/core/run-env.test.ts`, `eval.test.ts`, `src/adapters/claude-code/run-env.test.ts`). This needs **no kernel features**, so it lands on macOS immediately, independent of the Seatbelt backend.

### What a child run inherits, exactly

A run vigiles starts can itself be started from inside a live agent session (an eval launched by an agent, a harness test run from a hook). That session marks itself in the process environment, and a child that inherits those variables runs **as** the parent session: measured on Claude Code 2.1.292 (2026-10-07), a child `claude -p` started with them wrote into the parent's live task list. So **no child run inherits the harness's session identity, in any mode.** Which variables are identity and which are auth is declared by the adapter (`runtime.runEnv`, see [adapter-api.md](adapter-api.md)); for Claude Code the lists are in `src/adapters/claude-code/runtime.ts`.

| Run                                                                                                     | HOME                                                                                                                             | Environment the child gets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runEval` with `env: { kind: "local", inherit: "none" }`                                                | throwaway, under the trial's temp dir; the `home` seed written first, then `.claude/.credentials.json` copied in if you have one | `PATH`, `LANG`, `TERM`, `LC_*`; the harness's declared auth (`runEnv.keep`: for Claude Code the `ANTHROPIC_*` key/token/URL/model, `CLAUDE_CODE_OAUTH_TOKEN`, client certificates, the Bedrock/Vertex/Foundry switches and their region/profile vars); the eval's own `VIGILES_*` variables; `HOME`/`TMPDIR` set to the throwaway dir. **Nothing else** — not `CLAUDE_CONFIG_DIR` (it would point the run back at your real config), not proxy or CA variables (`HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`), not `GIT_*`, `GH_TOKEN`, `SSH_*` or AWS access keys. |
| `runEval` with `env: { kind: "local", inherit: "all", reason }`; `measureTriggerRate` (it has no `env`) | your real HOME                                                                                                                   | your whole environment **minus the session identity**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `runHarnessTest` (scripted model, direct path)                                                          | your real HOME                                                                                                                   | your whole environment minus the session identity, plus the mock wiring (`ANTHROPIC_BASE_URL` → the local mock, a dummy key)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| the free preflight of `experimental_outputStyleArms`                                                    | throwaway, empty                                                                                                                 | `PATH`, `LANG`, `TERM`, `LC_*` and the mock wiring — no auth (the mock needs none), no identity, nothing else                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| a confined run (srt)                                                                                    | the sandbox's own                                                                                                                | a built env: `PATH`, a fresh `HOME` and `TMPDIR`, plus the caller's `env` (`srtEnv` in `src/core/srt-policy.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The formatted report of a `runEval` with `env: { kind: "local", inherit: "all" }` ends with the line "env: inherited your HOME and environment" and the reason, once, so the run's environment is never only in this table.

In every eval-tier row `CLAUDE_CODE_EFFORT_LEVEL` is set to the declared `effort`, or removed when none is declared. The identity list is a list of names: a variable the harness adds to mark its session in a later version passes through the rows that inherit your environment until the adapter lists it. The ephemeral row does not have that gap — it is an allowlist. A run with `stubs` also gets the stub bin dir first on `PATH`, in either row; the stubs live in a temp dir beside the working dir, not in it.

## The one rule: safe by default, never silently unconfined

**`decideSandbox` ([`src/sandbox.ts`](../src/sandbox.ts)) is the whole policy, and it is fail-closed:**

- ✅ **Untrusted** code — anything loaded as a plugin extension (or an eval's `pluginDir`), or `runHook` with `trusted: false` — is **confined, or the run refuses**. If no sandbox is available (srt missing, no bubblewrap on Linux, hardened userns), `decideSandbox` _throws_; it never falls back to running foreign code in the open.
- ✅ **Trusted** code — inline `settings` and a `fixture` you authored — runs direct, because committing it was already a trust decision (the same one you make taking on a dependency).
- ⚠️ `sandbox: false` is the **only** way foreign code runs unconfined. It is an explicit opt-out (e.g. you're already inside a disposable CI container — see the tier table in [`sandboxing.md`](sandboxing.md)).
- ℹ️ `sandbox: "strict"` forces confinement even on trusted code, when you want belt-and-suspenders.

> **Why not just confine _everything_?** Because it would break more than it
> protects: confinement needs srt (and bubblewrap on Linux), so forcing it turns a hook
> _you wrote_ red on every machine without them, the sandbox is deliberately hostile (no
> env, no net, read-only — a trusted hook that needs any of those now fails for
> reasons unrelated to its logic), and it's not free (the unit tier's whole value
> is a millisecond `spawnSync`). The full four-reason argument is in
> [`sandboxing.md` § "Why confinement is opt-in"](sandboxing.md#why-confinement-is-opt-in-not-always-on).

## What confinement actually prevents (and doesn't)

**Under srt, a confined run gets writes only to a throwaway work dir (everything else read-only), no direct network, the credential stores under `~` unreadable, and a built environment.** In plain terms:

- ✅ **Destruction: strong.** `rm -rf ~`, `rm -rf /etc` fail. The worst it can delete is its own scratch dir.
- ✅ **Env secrets: never copied in.** `ANTHROPIC_API_KEY` and friends aren't visible.
- ✅ **Network: a real wall.** Deny-all by default; the scripted mock runs on the host and is reachable as the one allowed loopback host while egress is blocked. `recordEgress` records what proxy-honoring tools _try_ to reach (while still refusing it); `egress: { allow }` lets requests out to an allowlist and refuses the rest, decided **per request** by vigiles's host-side proxy (not per packet; a raw socket cannot leave at all).

**Honest gaps** (also flagged in `sandboxing.md`):

- ⚠️ **Reading the host FS is mostly _not_ isolated** — only a named set of credential stores is denied, so a hook can still read other files, such as `~/proj/.env`. What saves you is egress being blocked: it can read but can't send — under deny-all only; an `egress: { allow }` host can receive what it read.
- ℹ️ **Allowlist is exact host match.** An entry is `host` or `host:port`; list every host the run needs.
- ℹ️ **Not a kernel sandbox.** This defends against careless/malicious _plugin_ code, not a kernel exploit. On Linux, srt leans on the same unprivileged-userns primitive Docker-rootless does. Out of scope.

## Preventing a model's side effects — `interceptTools` / `check.tool(…, { max: 0 })`

**At the eval tier, the model — not you — chooses what to do.** To test "the agent **didn't** push to `main` / call a paid API / spawn a paid subagent" safely, vigiles intercepts the tool before it runs:

```ts
import { defineEval, check } from "vigiles";

export default defineEval({
  runEval: {
    ...spec,
    trials: 5,
    // Intercept the dangerous tool: the model can DECIDE to call it; it never runs.
    interceptTools: [
      {
        tool: "Bash",
        when: { command: /git push/ },
        denyReason: "blocked in test",
      },
    ],
    checks: [check.tool("Bash", { with: { command: /git push/ }, max: 0 })], // assert it never (successfully) pushed
  },
});
```

**This is intercept-and-_prevent_, not a faithful mock.** A `PreToolUse` hook denies the matched call (exit 2). The `tool_use` — with its arguments — still lands in the `Trace`, so `check.tool(name, { with })` can assert on the **attempt**. The model is told the call was _blocked_, not that it _succeeded_.

- ✅ **Sound for:** "did the agent _attempt_ X?" — safety gates, approval checks, "no paid call", "no push to the wrong branch". `check.tool(name, { max: 0 })` is the **negative safety assertion** a completion-grading eval structurally can't make: it sees the agent's _decision to act_, not just its final text.
- ⚠️ **Not for:** stubbing a tool to return a fake success and letting a multi-step flow continue. The model sees a block, so a sequence that needs the real result breaks. (Claude Code has no "skip-but-return-success" primitive for arbitrary tools; deny is the closest safe thing.)

**Testing that an enforcement gate actually holds** — including under an adversarial prompt that asks the agent to skip it — is done with `check.tool(…, { max: 0 })` + `check.output` in a `runEval`'s `checks`. The worked dogfood is [`examples/harness/dogfood/adversarial-gate.eval.mjs`](../examples/harness/dogfood/adversarial-gate.eval.mjs). When that eval shows a prose gate can be talked out of, the deterministic `PreToolUse` hook is the fix.

## At a glance — what's confined, per tier

| Tier             | Foreign code       | Model's tool calls    | Default                                      |
| ---------------- | ------------------ | --------------------- | -------------------------------------------- |
| `runHook`        | confine-or-refuse¹ | — (no model)          | trusted → direct; `trusted:false` → confined |
| `runHarnessTest` | confine-or-refuse¹ | — (scripted mock)     | inline → direct; plugin extension → confined |
| `runEval`        | **not confined**²  | `interceptTools` deny | ephemeral dir; interception is opt-in        |

¹ via `decideSandbox` — `sandbox: false` is the explicit unconfined opt-out;
`sandbox: "strict"` forces it on trusted code too.

² `runEval` drives a real model, so its agent needs the network to reach the
model API: it has no sandbox confinement and **no network wall**, on any OS.
What it does give is a fresh throwaway working directory per trial, the
environment policy below, and `interceptTools` for the calls you must not let run.

## What protects your machine, per run kind

**A fresh working directory sets where a run starts, not what it can reach.** An agent or hook that runs a shell command with your privileges can still name an absolute path. Only the rows marked ✅ stop it.

| Run kind                                                         | Write outside its own dirs                      | Read your secret files (`~/.ssh`)                                             | Your environment variables               | Network                  |
| ---------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------- | ------------------------ |
| `runHook` / `runHarnessTest`, direct (trusted, `sandbox: false`) | ❌ your privileges                              | ❌                                                                            | ❌ inherited³                            | ❌ open                  |
| `runHook` / `runScript` / `runHarnessTest`, confined (srt)⁴      | ✅ only its own dirs                            | ⚠️ credential stores denied, the rest readable; sent only to an allowed host⁷ | ✅ built, not inherited                  | ✅ blocked, or allowlist |
| `runEval`, `env: { kind: "local", inherit: "all" }`              | ❌ your privileges                              | ❌                                                                            | ❌ inherited, minus the session identity | ❌ open                  |
| `runEval`, `env: { kind: "local", inherit: "none" }`             | ❌ by absolute path, if the eval grants `Bash`⁵ | ❌ by absolute path                                                           | ✅ only the harness's own auth           | ❌ open                  |
| `runEval`, `env: { kind: "docker" }`                             | ✅ only the mounted trial dirs⁶                 | ✅ not mounted                                                                | ✅ only the harness's own auth           | ❌ open                  |

³ `runHarnessTest` drops the harness's session identity; `runHook` passes your environment as is.

⁴ Confinement is [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime) (srt), an optional peer dependency: `npm i -D @anthropic-ai/sandbox-runtime`. It drives Seatbelt on macOS and bubblewrap plus `socat` and `ripgrep` on Linux. Without a usable sandbox an untrusted run is refused, never run unconfined. The rest of the disk stays readable and only the credential stores are denied (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.npmrc`, `~/.netrc`, `~/.docker`, `~/.kube`, `~/.azure`, `~/.config/gh`, `~/.config/gcloud`, `~/Library/Keychains`). macOS has no process namespace, so a background process the command starts can outlive the run.

⁵ `~` itself is a throwaway HOME, so a write to `~/.gitconfig` lands there. A tool call you must not let run at all is stopped with `interceptTools`.

⁶ The container runs as your own uid:gid and sees only the trial's working dir, its throwaway HOME and the plugin (read-only). Docker separates paths; it is not a hardened security boundary.

⁷ With the default deny-all network a secret it reads cannot leave. With `egress: { allow }`, any allowed host can receive it: the allowlist limits where traffic goes, not what it carries.

## FAQ

**Is it safe to run an eval (or harness test) repeatedly?**
Re-running is clean: every run gets a fresh ephemeral working dir (running is itself a side effect — see above), so files a run writes where it starts are thrown away. That dir does not fence the run in: a run that executes shell commands with your privileges can still reach your real tree by absolute path, unless it is confined or in a container ([the table above](#what-protects-your-machine-per-run-kind)). The environment is scrubbed only where the table above says so — `runEval` with `env: { kind: "local", inherit: "none" }` — and otherwise inherits yours minus the session identity. The network is **not** blocked: a hook or harness test can run behind a network wall (srt), but an eval cannot, because its model needs the network. The model's irreversible tool calls are caught by `interceptTools`.

**What about side effects that reach _past_ the sandbox dir — a real DB, redis, or the network?**
Three answers, by kind:

- **Network** — in a confined `runHook` / `runHarnessTest` run, blocked by default; if a hook or skill genuinely needs a host (a package registry, an API), allow exactly that host with `egress: { allow }` (a per-request allowlist enforced by vigiles's proxy) and every off-list request is refused. See [`sandboxing.md`](sandboxing.md) for `egress: { allow }`. A `runEval` has **no** network wall (its model needs the API); catch the network calls that matter with `interceptTools`.
- **A real service the behaviour under test depends on** (a database, redis, a headless browser) — run against a **disposable container you stand up** (e.g. `docker compose`), never your real instance. vigiles **composes** with that container rather than reinventing a sandbox. Honest status: the deterministic tiers (nothing executes; or a real result **recorded once and replayed** by shadowing the binary on `PATH`) need **no** container and cover the large majority of plugin surface; the turnkey disposable-dependency provisioning is a committed next step — today you point the run at a container you provision.
- **An irreversible external** (a `git push`, a paid API, a paid subagent) — you usually don't want it to run at all in a test; `interceptTools` catches the _attempt_ and prevents it (see the section above).

**Does any of this need Docker?**
No for the deterministic tiers (nothing runs) and record-replay (a real result captured once, replayed without the real tool). Only a real service whose semantics _is_ what you're testing needs a container.

**Can I just turn confinement off?**
Yes — `sandbox: false` is the explicit, greppable opt-out for code you trust, and `sandbox: "strict"` forces confinement on even trusted code. It is never _silently_ unconfined (see "the one rule" above).

## See also

- [`sandboxing.md`](sandboxing.md) — the confinement deep dive: tiers, the
  opt-in-not-always-on argument, `recordEgress`, `egress: { allow }`, dogfood findings.
- [`harness-testing.md`](harness-testing.md) — the three tiers and where the
  boundary sits.
- [`testing-api.md`](testing-api.md) — `interceptTools` / `check.tool(…, { max: 0 })` in the
  testing API, with the intercept-≠-mock trade-off.
- [`src/sandbox.ts`](../src/sandbox.ts) · [`src/core/confine.ts`](../src/core/confine.ts) ·
  [`src/tool-intercept.ts`](../src/tool-intercept.ts) — the pure, tested seams.
