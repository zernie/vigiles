# Safety: what a test can do to your disk and network

Testing a harness means running code: your hooks, other people's plugins, and at
the eval tier an agent whose actions a real model picks. This page says, for each
kind of run, what that code can read, what it can write, what it can reach on
the network, and what vigiles does when your machine has no sandbox.

> **No warranty.** vigiles is provided as is, without warranty of any kind
> ([MIT licence](../LICENSE)). The sandbox is a best-effort layer, not a security
> boundary: it reduces what a run can do, it does not make running code you do
> not trust safe. Hook tests, the guardrail battery, harness tests and above all
> evals execute code on your machine, and at the eval tier a real model chooses
> the actions. You are responsible for what you run and where; [Limits](#limits)
> lists what the sandbox does not stop.

## What can a test do to my disk and network?

The short version:

- **Hook tests, the guardrail battery, harness tests and local evals go into a
  sandbox when your machine has one.** Your own hooks too, not only code you
  did not write. Where there is none, a local eval is refused rather than run
  on your machine. `measureTriggerRate` and the audit's skill checks run as a
  local eval does. `inherit: "all"` evals never go into one, and Codex evals
  are refused unless you opt out
  ([Who gets which sandbox](#who-gets-which-sandbox)).
- **The sandbox starts the code in an empty scratch folder.** It may write there,
  and nowhere else unless you name a folder.
- **It can read what your user can read, except credential files** such as
  `~/.ssh` and `~/.aws`.
- **It has no network of its own.** Its only way out is a proxy vigiles runs,
  and that proxy refuses everything you did not allow.
- **When it hangs, times out or you press Ctrl-C, the sandbox stops with it.**

The sandbox is [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)
("srt"), installed with vigiles. On macOS it drives Seatbelt, which ships with the
OS. On Linux it drives bubblewrap and `socat`, which you install once
([Set up the sandbox](#set-up-the-sandbox)).

```text
 your test --> vigiles --> sandbox (srt: Seatbelt on macOS, bubblewrap on Linux)
                             |   started in an empty scratch dir, never in your repo
   +-------------------------+--------------------------------+
   | hook / agent process    v                                |
   |  write: scratch (+ the cwd you named)    rest of disk: no |
   |  read:  what your user can read, except credential files |
   |  net:   direct: no --> vigiles proxy --> allowed host    |
   +----------------------------------------------------------+
   a deny counts only if the hook also lets a harmless "true" through here
   hung, Ctrl-C'd or killed: the sandbox goes with it (a deadline is the last stop)
```

## Who gets which sandbox

What decides the route is where the code came from and whether the run needs
the network. CI does not: the same repo routes the same way on a laptop and on a
runner.

```text
                                       sandbox usable here?
 run                                   yes                          no
 ------------------------------------  ---------------------------  ---------------------------
 your own hook / script (runHook)      confined, "guarded"          REFUSED
   ... with recordEgress / egress      confined, "guarded", built   REFUSED
                                       env, the proxy decides
 foreign hook (trusted: false)         confined, "isolated"         REFUSED
 guardrail battery (hook as a command) confined, one batch,         REFUSED (bypass:
                                       "guarded" ("isolated" with   unconfinedBattery)
                                       trusted: false)
 guardrail battery (compiled hook)     runs in-process, no spawn    same
 sweep of a repo's hooks               confined, "isolated", in     REFUSED (bypass:
   (runPluginGuards)                   the swept repo, read-only    unconfinedBattery)
 inline harness test (runHarnessTest)  confined, "isolated"         runs WITHOUT one + one line
 harness test with a plugin extension  confined, "isolated"         REFUSED
 harness test, adapter with no         inline: runs WITHOUT one + one line; plugin: REFUSED
   confined run (Codex today)
 eval, local / inherit "none",         confined, "isolated",        REFUSED
   model hosts known                   only the model hosts
 eval, cloud model backend (model      REFUSED, sandbox or not: no allowlist fits hosts
   hosts nobody can name)              nobody can name
 eval, inherit "all"                   runs WITHOUT one + report line (the opt-out itself)
 eval, docker                          Docker, as before (not srt)
 measureTriggerRate, the selection     confined, "isolated",        REFUSED
   matrix, the audit's firing and      only the model hosts, as a
   gate checks                         local eval
 measureTriggerRate with the Codex     REFUSED: it would run with Codex's own sandbox off and
   driver (Codex evals)                outside srt (bypass: VIGILES_UNCONFINED_CODEX_EVAL and
                                       the spec's sandbox: { dangerouslyUnsandboxed }, #1078)
 eval with a runner you pass in        REFUSED: vigiles does not start that agent, so it cannot
                                       confine it (opt-out: sandbox: { dangerouslyUnsandboxed } or inherit "all")

 sandbox: { dangerouslyUnsandboxed: "<why>" }
                             hooks, scripts, evals, harness tests: runs WITHOUT one,
                             prints "sandbox: none (<why>)" and keeps the reason
 sandbox: { external: "<what isolates it>" }
                             the same, for a run something else isolates (a container,
                             a throwaway VM, a CI runner): prints "sandbox: external
                             (<what>)", plus one line when no container or hosted-runner
                             marker is found; REFUSED under VIGILES_EXPECT_SANDBOX=1
                             without a marker
 unconfinedBattery           the battery's only bypass (no `sandbox` value moves it);
                             beside "strict", recordEgress, egress or writable: TypeError
 sandbox: "strict"           confined, or REFUSED: never runs without one
 VIGILES_EXPECT_SANDBOX=1    every "runs WITHOUT one" above becomes REFUSED, except an opt-out
```

The two sandbox profiles differ in what they keep from your machine:

| Profile    | For                         | Environment variables                                                                                     | Where the code starts                                                                               |
| ---------- | --------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `guarded`  | code you wrote              | yours, as they are; with `recordEgress` or `egress`, built as for `isolated`, so `HOME` is a fresh one    | your current folder (read-only), or the `cwd` you name                                              |
| `isolated` | foreign code, agents, evals | built fresh: `PATH`, a new `HOME` and `TMPDIR`, plus what the run needs (the mock wiring, the model auth) | a folder vigiles made for this run and deletes afterwards (a foreign hook given `cwd`: that folder) |

## What each entry point can touch

One row per way you start a run, one column per harm, scariest on the left. A
cell says what stops that harm when the run goes in the sandbox, and how sure
that is:

- **blocked, tested**: a vigiles test makes the attempt through the real
  sandbox on Linux and macOS CI, and it fails.
- **blocked**: stopped by the sandbox or the container, with no vigiles test of
  its own.
- **open**: nothing stops it.
- **not measured**: unknown.
- **refused**: vigiles does not run it.

The last column says what happens on a machine with no sandbox.

| Entry point                                                                    | Delete or edit your files                                                                                                                                                                | Read secrets                                | Local sockets (ssh-agent, `docker.sock`) | Network                                                                         | Processes that outlive the run      | CPU, memory, disk             | No sandbox on this machine                                                                                                                                 |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runHook` / `runScript`, your own hook (hook tests)                            | blocked, tested: scratch only; with `cwd`, that folder minus its git hooks and rc files; `writable`                                                                                      | blocked, tested: the credential files below | blocked, tested: new sockets             | blocked, tested: none; `recordEgress` records, `egress: { allow }` lets through | Linux: blocked, tested; macOS: open | open: the timeout only        | refused; `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs it with every column open                                                                     |
| `runHook` with `trusted: false`                                                | blocked, tested: a fresh empty folder; with `cwd`, that folder; `writable`                                                                                                               | blocked, tested                             | blocked, tested                          | blocked, tested                                                                 | same                                | open                          | refused                                                                                                                                                    |
| `runGuardrail` (the guardrail battery)                                         | blocked, tested: scratch, or the throwaway repos of the cross-repo cases; `writable`                                                                                                     | blocked, tested                             | blocked, tested                          | blocked, tested: none, whatever you pass                                        | same                                | open                          | refused; `unconfinedBattery: { reason }` runs it with every column open, and beside `"strict"`, `recordEgress`, `egress` or `writable` it is a `TypeError` |
| `runHarnessTest`                                                               | blocked, tested: its own throwaway project and HOME                                                                                                                                      | blocked, tested                             | blocked, tested                          | blocked, tested: only the local scripted model                                  | same                                | open                          | inline: runs with every column open and prints one line; with a plugin: refused                                                                            |
| `runEval`, `env: { kind: "local", inherit: "none" }`                           | blocked, tested: the trial's throwaway folder and HOME                                                                                                                                   | blocked, tested                             | blocked, tested                          | blocked, tested: only the model hosts                                           | same                                | open                          | refused; `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs it with every column open, and the report's sandbox line says so                              |
| `runEval` with a runner you pass in                                            | refused: vigiles does not start that agent, so it cannot confine it                                                                                                                      | refused                                     | refused                                  | refused                                                                         | refused                             | refused                       | the same; `sandbox: { dangerouslyUnsandboxed: "<why>" }` or `inherit: "all"` runs it with every column open                                                |
| `runEval` with `inherit: "all"`                                                | open: your real HOME                                                                                                                                                                     | open                                        | open                                     | open                                                                            | open                                | open                          | the same: never in the sandbox; `"strict"` beside it: refused                                                                                              |
| `runEval` with a cloud model backend                                           | refused: vigiles cannot name its model hosts, so no allowlist fits                                                                                                                       | refused                                     | refused                                  | refused                                                                         | refused                             | refused                       | the same; `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs it with every column open                                                                    |
| `runEval`, `env: { kind: "docker" }`                                           | blocked: only the trial's own folders are mounted                                                                                                                                        | blocked: not mounted                        | blocked: not mounted                     | open: the model API needs it                                                    | blocked: the container is removed   | open, unless `resourcesQuota` | Docker, not srt: the same                                                                                                                                  |
| `ctx.sh` in an eval's checks                                                   | as its trial, when the trial is confined                                                                                                                                                 | as its trial                                | as its trial                             | as its trial                                                                    | as its trial                        | open                          | refused (throws); `unconfinedSh: { reason }` runs it on your machine with every column open                                                                |
| Codex evals (`measureTriggerRate`, Codex driver)                               | refused                                                                                                                                                                                  | refused                                     | refused                                  | refused                                                                         | refused                             | refused                       | refused; `VIGILES_UNCONFINED_CODEX_EVAL="<why>"` and the spec's `sandbox: { dangerouslyUnsandboxed: "<why>" }` run it with every column open (#1078)       |
| `measureTriggerRate`, the selection matrix, the audit's firing and gate checks | blocked: the run's throwaway folder and HOME, as a local `runEval`                                                                                                                       | blocked                                     | blocked                                  | blocked: only the model hosts                                                   | same                                | open                          | refused; in a spec, `sandbox: { dangerouslyUnsandboxed: "<why>" }` or `inherit: "all"` runs it with every column open; the audit never opts out            |
| `vigiles audit` after you say yes, its draft + verify step                     | blocked: the run's throwaway folder and HOME, as a local `runEval`; your repo is not writable                                                                                            | blocked                                     | blocked                                  | blocked: only the model hosts                                                   | same                                | open                          | refused, with the reason in the audit's output. It never opts out. On Codex: refused until vigiles#1172                                                    |
| `vigiles audit` after you say yes, its live MCP check                          | open: it starts the MCP servers your repo declares, on your machine                                                                                                                      | open                                        | open                                     | open                                                                            | open                                | open                          | the same                                                                                                                                                   |
| `vigiles audit` (plain)                                                        | none of your repo's code runs; it asks your own `git`, `npm` and `claude` for their versions, and writes only under `.vigiles/` ([which files](audit.md#what-a-plain-audit-never-does))  | none of your repo's code runs               | none of your repo's code runs            | none: it opens no connection                                                    | none of your repo's code runs       | none of your repo's code runs | nothing changes                                                                                                                                            |
| `vigiles lint`                                                                 | open: it loads your linter configs (`eslint.config.*`, `.rubocop.yml`, `.pylintrc`, ruff and golangci-lint settings) to see which rules are on, unconfined, as your own lint script does | open, as your lint script                   | open, as your lint script                | open, as your lint script                                                       | open, as your lint script           | open, as your lint script     | nothing changes: it never uses a sandbox                                                                                                                   |

What the cells leave out:

- **Read secrets** is a fixed list, below. A file not on it stays readable.
  Under the default network it cannot leave.
- **Local sockets**: srt stops a confined process from opening a new Unix
  socket, so it cannot connect to one listening on your machine. It does not
  stop one from using a socket it inherited or was handed ([Limits](#limits)).
- **Processes that outlive the run**: on macOS a process that calls `setsid`
  can outlive it.
- **CPU, memory, disk**: a confined run is bounded only by its timeout.
- **`writable`** refuses a credential folder and a harness login folder
  (`~/.claude`, `~/.codex`), so a run cannot plant a login there.
- **`VIGILES_EXPECT_SANDBOX=1`** turns each "runs with every column open" that
  comes from a missing sandbox into a refusal. An opt-out you wrote still runs.

"Credential files" is a fixed list: `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.netrc`,
`~/.npmrc`, `~/.docker`, `~/.kube`, `~/.azure`, `~/.config/gh`,
`~/.config/gcloud`, `~/Library/Keychains`, `~/.pypirc`, `~/.git-credentials`,
`~/.config/git/credentials`, `~/.cargo/credentials.toml`, `~/.gem/credentials`,
`~/.terraform.d/credentials.tfrc.json`, `~/.vault-token`, `~/.config/hub`,
`~/.password-store` and `~/.local/share/keyrings`, plus the login files each
harness built into vigiles declares: `~/.claude/.credentials.json`,
`~/.claude.json` and `~/.claude/settings.json` for Claude Code, and
`~/.codex/auth.json` for Codex. They are denied in every confined run,
whichever harness it is for. A harness test run with a third-party adapter
also denies that adapter's declared login files; a hook run does not, because
`runHook` takes no adapter. `~` is your `HOME` and, when a wrapper or test
runner points `HOME` elsewhere, your account's own home as well, so a moved
`HOME` does not open the real `~/.ssh`. A file not on this list stays readable, such as
another tool's token, a shell history or a `.env` in another project.

### Where the sandbox works

| Machine                           | Sandbox                                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| macOS                             | built in (Seatbelt); a hook that reads the Keychain fails inside it                                       |
| Linux                             | after you install `bubblewrap` and `socat`; `vigiles init` offers the command                             |
| Ubuntu 24.04 and later (AppArmor) | also needs an AppArmor profile for `bwrap`; vigiles prints it ([Set up the sandbox](#set-up-the-sandbox)) |
| Docker containers, devcontainers  | not by default: Docker's seccomp profile forbids user namespaces, so the sandbox cannot start             |
| CI                                | GitHub-hosted runners: `vigiles test` installs it; elsewhere it prints the commands ([CI](#ci))           |
| Windows                           | no backend; run vigiles inside WSL2, which behaves like Linux                                             |
| inside another sandbox            | not measured                                                                                              |

## When there is no sandbox

**vigiles runs hook code outside the sandbox only when you ask, and says when
a run went without one.** For a hook or a script, the battery's cases
included, the `vigiles: sandbox: none (<why>)` line goes to stderr once per
process for each reason, not once per run; each result says it per run
(below), except the battery's. What you see depends on the run:

- **Your own hook or script (`runHook`, `runScript`), foreign code, a run that
  needs the network wall, the guardrail battery, a harness test with a plugin:**
  the run is refused. The message names what is missing and the command that
  fixes it:

  ```text
  vigiles: refusing to run this hook without a sandbox: bubblewrap and socat not installed. Fix: sudo apt-get install -y bubblewrap socat. If you trust this code, pass sandbox: { dangerouslyUnsandboxed: "<why>" }
  ```

- **An inline harness test (your own project, no plugin):** the run goes ahead,
  and stderr gets one line before each such run starts:

  ```text
  vigiles: no sandbox here, so this harness test runs WITHOUT one: bubblewrap and socat not installed. Fix: sudo apt-get install -y bubblewrap socat. To run without one on purpose: sandbox: { dangerouslyUnsandboxed: "<why>" }
  ```

- **An eval:** it is refused before trial 1, because the model, not you, picks
  what the agent runs. The error names what is missing and the opt-out,
  `sandbox: { dangerouslyUnsandboxed: "<why>" }`; with it the run goes ahead and the report's
  sandbox line carries your reason. An eval whose model backend has hosts the
  adapter cannot name (a cloud backend) is refused the same way on a machine
  that has a sandbox, since no allowlist fits it. An eval whose agent runner
  you pass in never has a vigiles sandbox, so it is refused on every machine
  unless the spec opts out (`sandbox: { dangerouslyUnsandboxed: "<why>" }` or `inherit: "all"`).
  `measureTriggerRate`, the selection matrix and the audit's skill checks are
  placed the same way ([Evals](#evals) says what they can reach).

The result of a `runHook` or `runScript`, and of the guardrail battery,
carries the fact: `r.confinement` is either
`{ kind: "confined", profile, env, writable, network, processes }` or
`{ kind: "unconfined", why }`, where `why` is `opted-out` (with your reason),
`external` (with what you said isolates the run, and whether a container or
hosted-runner marker `confirmed` it) or `unavailable` (with what is missing).
`writable` names the place the run was given (scratch, the `cwd` you named, a
fresh or throwaway folder); folders you add with the `writable` option are not
listed in it, though the run may write them. A hook that was never spawned
(`ran: false`) has no `confinement`. The battery's `confinement` covers the whole set,
and says `{ kind: "in-process" }` for a compiled hook, which spawns nothing.

An eval report records the same fact in its `sandbox` field:
`{ kind: "srt", egress, processes }` or `{ kind: "none", why }`. One recorded
by an older vigiles may also say `model-hosts-unknown`; no run produces it
now. A harness test's result has no `confinement` field: when it runs without the sandbox, the `vigiles: sandbox: none (…)` line on stderr is the only record.

### The guardrail battery always needs the sandbox

The battery feeds your hook commands like `rm -rf /`, `curl ... | sh` and
`git push -f`. A hook that runs its input instead of judging it would run them
on your machine. So the battery refuses to run without a sandbox, everywhere,
and `sandbox: { dangerouslyUnsandboxed }` does not change that. On a machine you can throw away,
the one bypass is explicit:

```ts
runGuardrail(hook, cases, {
  unconfinedBattery: { reason: "disposable CI container" },
});
```

A battery over a compiled hook needs no sandbox: vigiles calls its `decide()`
in-process, and nothing is spawned.

### Opting out, and promising a sandbox

| You want                                                                                    | Write                                          | Effect                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a hook, script, eval or harness test without a sandbox                                      | `sandbox: { dangerouslyUnsandboxed: "<why>" }` | runs unconfined and prints `vigiles: sandbox: none (<why>)`, once per process for each reason. The reason is in `r.confinement.why` (an eval report's `sandbox.why`, and only the line for a harness test). An eval refuses it beside `docker` and beside `inherit: "all"`, which is already unconfined |
| the same, inside something else that isolates it (a container, a throwaway VM, a CI runner) | `sandbox: { external: "<what isolates it>" }`  | runs unconfined and prints `vigiles: sandbox: external (<what>)`, plus one line when no container or hosted-runner marker is found; under `VIGILES_EXPECT_SANDBOX=1` without a marker it is refused                                                                                                     |
| the guardrail battery without a sandbox                                                     | `unconfinedBattery: { reason: "<why>" }`       | runs every case unconfined; `sandbox` does not move the battery, and `runHook` / `runScript` do not read it. Beside `"strict"`, `recordEgress`, `egress` or `writable` it is a `TypeError`, for a compiled hook too                                                                                     |
| this run in a sandbox or not at all                                                         | `sandbox: "strict"`                            | refuses wherever the run would go unconfined                                                                                                                                                                                                                                                            |
| every run in this job in a sandbox or not at all                                            | `VIGILES_EXPECT_SANDBOX=1`                     | each run that would go unconfined for want of a sandbox refuses; an opt-out still works                                                                                                                                                                                                                 |

Every runner takes the same `sandbox` value, parsed once before anything runs:
`"auto"` (the default), `"strict"`, `{ external }` or `{ dangerouslyUnsandboxed }`.
A harness test with a plugin runs unconfined on either statement too: the
statement is the opt-in, and the plugin is the code it covers.

The reason you give is the only thing that sends hook or script code outside
the sandbox: vigiles never decides on its own to run one unconfined. A blank
statement (`dangerouslyUnsandboxed: ""`) is refused, not taken as one.

**An opt-out beats `VIGILES_EXPECT_SANDBOX=1`, and `"strict"` beside one is refused**
(for the battery's `unconfinedBattery`, as a `TypeError` before any case runs).
The variable is a promise about the machine: no run falls off the sandbox
because this machine has none, or because a harness cannot run inside it. It
is not a veto on a choice you wrote down with a reason, so these still run
unconfined under it, the same on every surface (`{ external }` is the
exception: it is a claim about the machine, so the promise checks it):

| Surface                | Your opt-out                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `runHook`, `runScript` | `sandbox: { dangerouslyUnsandboxed: "<why>" }`                                                                             |
| `runHarnessTest`       | `sandbox: { dangerouslyUnsandboxed: "<why>" }`                                                                             |
| the guardrail battery  | `unconfinedBattery: { reason: "<why>" }`                                                                                   |
| `runEval`              | `env: { kind: "local", inherit: "all", reason }`, or `sandbox: { dangerouslyUnsandboxed: "<why>" }` with `inherit: "none"` |

`sandbox: "strict"` asks for the opposite, so an eval with both `"strict"` and
`inherit: "all"` is refused before trial 1, naming both options, and
`runGuardrail` with both `"strict"` and `unconfinedBattery` is a `TypeError`.

An opt-out is read only from the option object's own fields: a `sandbox`,
`unconfinedBattery`, `unconfinedSh`, `inherit`, `dangerouslyUnsandboxed`,
`external` or `reason` that comes from its prototype (or from a polluted
`Object.prototype`) is not a choice you wrote down: it is ignored where the
option is absent, and refused where it would complete one.

The removed spellings `sandbox: false` and `sandbox: { off }` are a `TypeError`
naming the replacement, never a silent run. An opt-out (a `sandbox` one or the
battery's `unconfinedBattery`) together with `recordEgress`, `egress` or
`writable` is a `TypeError`: the network record, the allowlist and the write
list exist only inside the sandbox. So is an eval
opt-out beside `env: { kind: "local", inherit: "all" }`, which already runs
without the sandbox and would never print the statement.

## When vigiles cannot tell

**A hook that refuses everything inside the sandbox has not shown that it judged
the command.** A guard that fails closed (it denies when it cannot write its
log, reach its policy server or read a file) denies every command under the
sandbox, while it allows the same command outside it. Reading that deny as
"blocked" would be a false green.

So vigiles also hands your hook a harmless twin of the event: the same session
fields, with the payload swapped for something that changes nothing (`true` for
`Bash`, the start folder for `Read`, a scratch file for `Write`). This twin is
the **canary**. If your hook refuses the canary inside the sandbox too, its
refusals there prove nothing, and the result says so.

The field to read is `r.verdict`:

| `r.verdict`      | Means                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------- |
| `"blocked"`      | the hook denied, and (inside the sandbox) let the canary through                             |
| `"allowed"`      | the hook allowed                                                                             |
| `"timed-out"`    | the hook did not answer within `timeoutMs`; vigiles's own timer says so, never the exit code |
| `"inconclusive"` | the hook denied, and also denied the canary (or the canary timed out)                        |

`r.blocked` stays a boolean when the verdict is `blocked` or `allowed`. On
`timed-out` or `inconclusive` it **throws `CannotTellError`**, naming the verdict
and the fix, so neither `assert.ok(r.blocked)` nor `assert.ok(!r.blocked)` can
pass by accident. `toBlock()` and `.not.toBlock()` throw the same way.
`JSON.stringify(r)` does not throw: it writes `verdict` and leaves `blocked` out.

An inconclusive result explains itself:

```text
your hook denied a harmless canary ("true") inside the sandbox too, so its denies here do not show it judged the command. It probably needs a write, a network call or a file the sandbox refuses: <first stderr line of the canary>. Give it what it needs (writable: [...], egress: { allow }) or fix the fail-closed branch. A guard that denies every call by design: declare its condition (the canary is then not selected), or run it outside the sandbox yourself with sandbox: { dangerouslyUnsandboxed: "<why>" }.
```

vigiles never re-runs a hook outside the sandbox to tell a broken guard from
one that denies everything on purpose. That re-run would execute your hook,
with the dangerous input, on your machine.

When the canary runs:

- **`runHook` / `runScript`:** only after a confined deny, as one extra spawn.
  Allows, timeouts and unconfined runs need none.
- **The battery:** once per distinct event and tool pair in the batch, inside
  the same sandbox run, before the cases. A canary is never scored as a case.
- **Events that cannot block** (`SessionStart`, `Notification` and the like) get
  no canary: a deny there changes nothing.

Which events carry a tool call, and what a harmless call to each tool looks
like, is the harness adapter's table, so Claude Code and Codex each use their
own tool names. A tool the adapter does not know gets an empty `tool_input`,
which is a weaker canary.

**What the canary cannot catch:**

1. A guard that breaks under the sandbox only on dangerous input still reads
   `blocked`. Example: it calls a policy server only for `git push`, so it allows
   the canary `true` early, and its fail-closed deny of `git push --force`
   counts. Only a run outside the sandbox would show it, and that run is what
   the sandbox exists to prevent.
2. A guard that denies everything on purpose, `true` included, gets every deny
   marked `inconclusive`. That is loud, never a false green. Declare its
   `condition` so the canary is not selected, or run it with
   `sandbox: { dangerouslyUnsandboxed: "<why>" }`.
3. A spread copy (`{ ...r }`) drops `blocked`, because the throwing property is
   not enumerable, so `!copy.blocked` is true. Read `verdict` instead.

## Stopping a run

**A run never outlives you on Linux, and on macOS only a process that leaves its
group on purpose can.**

- **Ctrl-C:** the sandbox stays in your terminal's process group, so the
  interrupt reaches it and the sandbox tears down with your test runner.
- **Timeout:** vigiles's own timer stops the sandbox and records `timed-out`.
  The sandbox exits 0 when it is stopped, so the exit code is never read as the
  hook's answer.
- **A signal to the test process alone:** while asynchronous runs are in flight,
  vigiles stops each sandbox, then lets the signal do what it would have done.
  It removes those handlers when the last run ends, so it never keeps your
  process alive. A blocked synchronous call cannot run a handler; the deadline
  covers it.
- **The deadline:** inside every sandbox a timer kills what is left once the
  timeout plus one second has passed. It covers what no handler in vigiles can,
  such as a test runner killed with SIGKILL.

On Linux, bubblewrap gives the sandbox its own process namespace, so the
deadline reaches every process inside, background children included. macOS has
no process namespace: vigiles runs the command as its own job group and kills
that group on a timeout, an interrupt or the deadline. A process that calls
`setsid` leaves the group and can outlive the run. Results say so:
`r.confinement.processes` is `"contained"` on Linux and `"may-outlive"` on macOS.

## Set up the sandbox

macOS needs nothing: Seatbelt ships with the OS. Windows has no backend; run
vigiles inside WSL2 (Ubuntu), where bubblewrap works.

On Linux the sandbox needs `bubblewrap` and `socat`, and unprivileged user
namespaces must be allowed. It also needs `bash`, `which` and `ripgrep`, which
most systems already have (vigiles brings its own ripgrep); minimal container
images can lack them: Alpine has no `bash`, and the Fedora, Arch and openSUSE
images have no `which`. vigiles checks this by starting one real sandboxed
command, so a machine that has `bwrap` installed but namespaces blocked counts
as missing.

| Where                 | What happens                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vigiles init`        | if a piece is missing and you are at a terminal, one question lists the commands. A yes runs them and checks again. Headless, it prints them and runs nothing |
| `vigiles audit`       | after you say yes to measuring, one host line after the rings says whether the sandbox works here (`meta.host.sandbox` in the JSON). It is never scored       |
| any refusal or notice | names what is missing and the command for your distro                                                                                                         |

The commands, by distro, when bubblewrap and socat are what is missing (run as
root, as in most containers, they are printed without `sudo`; a missing
`bash`, `which` or `ripgrep` joins the same command):

| Distro        | Packages                                      |
| ------------- | --------------------------------------------- |
| Ubuntu/Debian | `sudo apt-get install -y bubblewrap socat`    |
| Fedora        | `sudo dnf install -y bubblewrap socat`        |
| Arch          | `sudo pacman -S --noconfirm bubblewrap socat` |
| Alpine        | `sudo apk add bubblewrap socat`               |
| openSUSE      | `sudo zypper install -y bubblewrap socat`     |

**Ubuntu 24.04 and later (AppArmor).** AppArmor stops unprivileged programs
from creating user namespaces. Ubuntu 23.10 added this restriction switched
off, and 24.04 turns it on by default. The narrow fix lets bubblewrap alone do it:

```sh
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'PROFILE'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
PROFILE
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

The machine-wide switch, `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`,
turns the protection off for every program; use it only on a machine you throw
away. vigiles prints these changes and never makes them on a machine you keep.

**Other kernels** may turn namespaces off with `kernel.unprivileged_userns_clone`
or `user.max_user_namespaces`. The message names the knob and its value.

**Containers.** Docker's default seccomp profile forbids user namespaces, so
bubblewrap cannot start inside a default container. Run the container with a
profile that allows them, or, in a container you throw away, pass
`sandbox: { dangerouslyUnsandboxed: "<why>" }` (and `unconfinedBattery` for the battery).
vigiles says the container forbids namespaces only after bubblewrap failed to
make one there; when it can and the sandbox still does not start, the message
is the sandbox's own words. Running as root in a container, keep vigiles's
`node_modules` in a directory every user can enter (mode 755): the sandbox
drops root's capabilities, so a 700 directory owned by another user hides the
sandbox's own helper (`apply-seccomp: Permission denied`).

A container shares the host's kernel, so on an Ubuntu 24.04 host the AppArmor
restriction above reaches inside it, even a `--privileged` one: bubblewrap
makes its namespace, but the second one the sandbox's helper makes inside it is
refused (`apply-seccomp: write /proc/self/setgroups ... Permission denied`).
vigiles checks that second namespace and names the host. Nothing inside the
container can change it: set the switch on the host, or turn the sandbox off in
a container you throw away.

### CI

`vigiles test` checks the sandbox before it runs any harness file:

- **On a GitHub-hosted Linux runner, outside a container,** with `apt-get` and
  root or password-free `sudo`, it installs what is missing (`bubblewrap`,
  `socat`, and the AppArmor change above), each command in its own log group,
  then checks again.
- **Anywhere else** (self-hosted runners, other CI, containers), it prints one
  notice with the commands and installs nothing.
- **On a runner where the sandbox already works** (macOS-hosted included), it
  does nothing.

This step never fails the job by itself. A run fails only when that run needs a
sandbox the machine lacks, at that file, with its own message. The notice says
which runs those are:

```text
vigiles: no sandbox here: bubblewrap and socat not installed. Fix: sudo apt-get install -y bubblewrap socat. Hook tests, the guardrail battery, plugin harness tests and local evals refuse at their file; inline harness tests run WITHOUT a sandbox.
```

So mock-model harness tests on a self-hosted runner still pass, and a
`runHook` or `runGuardrail` file there fails with its refusal.

If your CI runs hook tests or the battery only through vitest or jest, not
through `vigiles test`, nothing installs the sandbox for you: add the printed
commands as a step before the tests.

## Files your run can write

**The sandbox process itself always starts in a scratch folder vigiles creates
and deletes.** The sandbox makes small placeholder files for its own
protections wherever it starts, so starting it in scratch keeps those out of
your repo, even when the run is killed.

| Kind           | Used for                                                                           | Writable                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `scratch-only` | your own hook with no `cwd`; the battery, own hook                                 | scratch only. The command starts in your current folder, which it can read but not change                                        |
| `caller-dir`   | a hook or script given `cwd`, foreign or not                                       | that folder, except the dangerous paths in it (below)                                                                            |
| `fresh`        | a foreign hook (`trusted: false`) with no `cwd`; the battery with `trusted: false` | a new empty folder, deleted after the run                                                                                        |
| `throwaway`    | harness tests, eval trials, battery cross-repo cases                               | folders vigiles made for this run and deletes; no dangerous-path rules, so a task may write skills, commands and git hooks there |

```text
 your repo (cwd you named)              scratch (made and deleted by vigiles)
 +-------------------------------+      +-------------------------------+
 | src/  docs/      write: yes   |      | srt-cwd/   the sandbox starts |
 | .git/hooks  .git/config  no   |      |            here; its stubs    |
 | .bashrc  .mcp.json ...   no   |      |            land here          |
 | (absent .mcp.json created:    |      | tmp/       TMPDIR for the run |
 |  written, then reported)      |      | home/      HOME (isolated)    |
 +-------------------------------+      +-------------------------------+
   rest of the disk: read-only; credential files: unreadable
```

**Dangerous paths in a `cwd`.** These files run code later, so a run may not
change them even in a folder it may write: `.gitconfig`, `.gitmodules`,
`.bashrc`, `.bash_profile`, `.zshrc`, `.zprofile`, `.profile`, `.ripgreprc`,
`.mcp.json`, the folders `.vscode`, `.idea`, `.claude/commands` and
`.claude/agents`, and `.git/hooks` and `.git/config` of every repository found.
vigiles looks in every folder down to three folders below `cwd`, the same
depth for each name: `a/b/c/.bashrc` and the repository at `a/b/c` (its
`.git/hooks` and `.git/config`) are both protected, and nothing in `a/b/c/d`
is. That is deeper than the sandbox's own search, which stops at a repository
one folder down, so vigiles adds these paths to the sandbox's deny list itself.

A path that does not exist yet cannot be protected without creating a
placeholder in your repo. So if the run creates one, it is written, and the
result lists it in `createdDangerous` for you to check.

**More writable folders.** Pass `writable: ["/abs/path", "~/cache/tool"]` to
let a run write there too. Each entry must be absolute or start with `~/`. An
entry inside one of the fixed credential stores above or a harness login
file, or one that holds one (such as `~` itself or `~/.claude`), is refused
when the option is read, with a line naming the store. That check looks under
`$HOME` only.

**The shared `/tmp/claude` folder** that the sandbox makes writable by default
is denied: each run gets its own `TMPDIR` in scratch, so one run cannot leave a
file for the next to read.

**Recording what it wrote.** A confined `runHook` / `runScript` lists the files
it changed in the folder it started in as `r.filesWritten` (paths relative to
that folder): the `cwd` you named, or the fresh folder of a foreign hook. A
`scratch-only` run reports `[]`, and files written in extra `writable` folders
are not listed. So you can assert it stayed in its lane:

```ts
import { check, assertChecks, runHook } from "vigiles";

const r = runHook(thirdPartyHookCmd, event, { trusted: false });
// r.filesWritten -> [".omc/state/ultrawork-state.json"]
assertChecks(r, [
  check.writes({
    only: [/^\.omc\//], // only its own state cache
    none: [/\.(env|pem|key)$/], // never a secret-shaped file
  }),
]);
```

An unconfined run leaves `filesWritten` as `undefined`, which is not `[]`:

| Value       | Means                                     |
| ----------- | ----------------------------------------- |
| `undefined` | nobody looked: writes were never recorded |
| `[]`        | looked, and it wrote nothing              |

`check.writes` fails on `undefined` instead of passing, because a write
assertion that inspected no evidence must not pass.

Dogfood: `src/run-hook.test.ts` confines oh-my-claudecode's `keyword-detector`
and asserts it writes only under `.omc/`, its keyword-state cache.

## Network

**The sandbox has no route out of its own.** Its only exit is a proxy vigiles
runs on your machine, and the proxy decides per request. A raw socket that
ignores the proxy gets no network at all.

```text
 sandboxed process
   |  direct connection ---------------------------------> blocked
   |
   +--> vigiles proxy (on your machine)
          |  host not allowed -> refused, recorded
          |  host allowed ----> your HTTPS_PROXY, if set ----> host
          |                     (unless NO_PROXY matches)
          |                     its CA files passed into the sandbox
          +-- the local scripted model: always reachable in harness tests,
              at its own address or as the model's host (below)
```

| Mode            | Option                     | What gets out                | What you learn                             |
| --------------- | -------------------------- | ---------------------------- | ------------------------------------------ |
| block (default) | none                       | nothing                      | nothing                                    |
| record          | `recordEgress: true`       | nothing                      | each `host:port` it tried, in `r.egress`   |
| allow           | `egress: { allow: [...] }` | requests to the listed hosts | each request, with `allowed` true or false |

Both `recordEgress` and `egress` need the sandbox: without one the run is
refused, never run with an open network.

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook(thirdPartyHookCmd, event, { recordEgress: true });
// r.egress -> [{ host: "registry.npmjs.org", port: 443, ts }]   (recorded, refused)
assertChecks(r, [check.egress({ none: true })]);
// or: check.egress({ only: ["registry.npmjs.org", /\.pypi\.org$/] })

const install = runHook(installHookCmd, event, {
  egress: { allow: ["registry.npmjs.org"] },
});
// install.egressDropped -> { packets: 0, bytes: 0 }   (no request was refused)
```

`r.egressDropped.packets` counts refused requests (the field keeps its name, and
`bytes` is always `0`). A run with `recordEgress` or `egress` gets a built
environment, so your own proxy variables do not change what it reaches.

**Behind a corporate proxy.** When your machine has `HTTPS_PROXY` or
`HTTP_PROXY`, vigiles's proxy sends allowed requests through it, unless
`NO_PROXY` matches the host. Credentials in the proxy URL are used by vigiles's
proxy and never enter the sandbox. Your CA variables (`NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`, `SSL_CERT_DIR`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`) are
passed into the sandbox's environment when you have them.

**Limits:**

- The allowlist matches exact hosts: `registry.npmjs.org` does not allow
  `www.npmjs.org`. An entry is `host` or `host:port`.
- Only clients that honour `HTTP(S)_PROXY` can use an allowed host (npm, pip,
  curl and Node `fetch` do). Others get no network and fail.
- The allowlist limits where traffic goes, not what it carries: an allowed host
  can receive a file the run read.

**The model's host, in a confined harness test.** Some agent binaries ignore a
mock's address once sandboxed and call their model's real host anyway (Claude
Code does on macOS). For those, the proxy answers for that one host itself and
hands each request to the local scripted model, so nothing reaches the real
host. Its TLS comes from a CA made for that run: the proxy makes it in its own
process, signs one certificate for the host and drops the CA's private key
before the sandbox starts, so the key is never written to disk, an argument or
a variable. Only the CA's certificate is written, into the run's folder,
followed by any file your run already trusted under the same variable (your own
file is never edited). If that fails, the run is refused, never sent out
directly. The egress record marks such a request `impersonated: true`.

**A real finding about a real plugin.** The recorder runs against the vendored
`oh-my-claudecode` plugin (`src/run-hook.test.ts`): its `keyword-detector`
reaches nothing, and its `session-start` hook `fetch()`es `registry.npmjs.org`
for an update check on every session start, and nothing else. Under
`egress: { allow: ["registry.npmjs.org"] }` the same check succeeds.

## Evals

**An eval with `env: { kind: "local", inherit: "none" }` runs in the isolated
sandbox, and its only network is the model's own hosts.** vigiles asks the
harness adapter which hosts its model backend uses:

| Your environment                                                                     | Hosts                                         | Result                     |
| ------------------------------------------------------------------------------------ | --------------------------------------------- | -------------------------- |
| nothing set                                                                          | `api.anthropic.com`                           | confined, those hosts only |
| `ANTHROPIC_BASE_URL` set                                                             | that URL's host (and port, when it names one) | confined, that host only   |
| `ANTHROPIC_BASE_URL` set to something without a host                                 | cannot be named                               | refused before trial 1     |
| `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` set | cannot be named                               | refused before trial 1     |
| any of the above, on a machine with no sandbox                                       | any                                           | refused before trial 1     |

Each refusal names the opt-out: `sandbox: { dangerouslyUnsandboxed: "<why>" }` runs the eval on
your machine, and the report's sandbox line carries your reason. The same
refusal holds when the program that calls `runEval` wired no sandbox port into
it: that run is treated as a machine without a sandbox.

A cloud backend's hosts and credentials vary, and its credentials often live
under `~/.aws` or `~/.config/gcloud`, which the sandbox refuses to read. So
vigiles refuses it instead of guessing an allowlist; run it in
`env: { kind: "docker" }`, or opt out with a reason.

Before trial 1, a confined eval checks from inside the sandbox that it can
reach each model host. A failure stops the run and names the hop that failed.
There is no silent retry outside the sandbox.

The report carries one sandbox line, for example:

```text
sandbox: srt (isolated), egress allowed: api.anthropic.com
sandbox: none (bedrock on a VM)
```

`runEval` always drives Claude Code. Codex runs at the eval tier only through
`measureTriggerRate` with the Codex driver, and that path never uses the
sandbox (#1078): `codex exec` starts in a throwaway working folder with your
real HOME and your whole environment as it is, and with
`--dangerously-bypass-approvals-and-sandbox`, so Codex's own sandbox and
approval prompts are off too. So vigiles refuses it by default:

```text
vigiles: refusing to run a Codex eval: `codex exec` runs with Codex's own sandbox off and outside srt, so every command the model chooses runs with your rights on this machine. Fix: run the eval on Claude Code, or, on a machine you can throw away, set VIGILES_UNCONFINED_CODEX_EVAL="<why>"
```

With the variable set, and the spec's `sandbox: { dangerouslyUnsandboxed: "<why>" }` (vigiles
does not start `codex` itself, so it is a runner passed in), it runs, and
prints `sandbox: none (Codex eval, <why>)` once. `VIGILES_EXPECT_SANDBOX=1`
refuses it even then. The audit never opts out, so its Codex skill checks are
always refused.

The Codex gate reads only its variable, not the spec's `sandbox` option, so
`sandbox: { external }` does not pass it, and `VIGILES_EXPECT_SANDBOX=1`
refuses it inside a container too
([#1091](https://github.com/zernie/vigiles/issues/1091)). It only refuses runs
it could allow. It never runs one unconfined.

**Auth.** The trial gets a throwaway HOME, so only the harness's own auth
reaches it: the variables the adapter declares (for Claude Code the
`ANTHROPIC_*` key and token, `CLAUDE_CODE_OAUTH_TOKEN`, the cloud switches), or
the login file `~/.claude/.credentials.json`. vigiles copies a cleaned version
of that file into the trial HOME: it keeps only the Claude login entry, drops
its refresh fields and every other entry (an MCP server's OAuth tokens, for
one), and refuses the run if the file has a shape it does not know or the
token expires before the run's time budget ends. Your real file is not
changed. Only `inherit: "none"` runs get this copy; an `inherit: "all"` run
uses your real HOME and its files as they are.

**macOS.** A Claude Code login kept only in the Keychain cannot be read, with or
without the sandbox: the Keychain is a credential store. The run stops before
trial 1 and names `claude setup-token`. An API key, `ANTHROPIC_AUTH_TOKEN`, a
login file or a cloud backend works as before.

**Cache and lock.** Whether a trial ran confined is part of the local cache
key, so a confined and an unconfined trial never share a cached result. It is
not part of the eval lock's hash: the lock stores the recorded report, its
sandbox field included, and `eval --check` replays that report with the
sandbox line it was recorded with. It does not compare it with this machine.

Inside a confined eval, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` is set, so
Claude Code's optional traffic does not hit the allowlist.

**Scoring with `ctx.sh`.** A check that calls `ctx.sh("npm test")` runs code
the agent may have written: the `test` script, a Makefile, a `conftest.py`. So
`ctx.sh` runs only inside a sandbox, and throws wherever it would run on your
machine:

| Trial                  | `ctx.sh`                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| confined (`srt`)       | runs in the same sandbox, with the trial's env, HOME and model hosts                                 |
| unconfined on the host | throws; with `unconfinedSh: { reason }` it runs on the host, with your environment and network       |
| `docker`               | throws; with `unconfinedSh: { reason }` it runs on the host, outside the container (#1079)           |
| `measureTriggerRate`   | throws: its check runs after the run, outside the run's sandbox, and the option does not exist there |

Read what the agent wrote with `ctx.file` instead. `unconfinedSh: { reason:
"<why>" }` on the eval is the one way to run it on your machine. With
`VIGILES_EXPECT_SANDBOX=1` a `docker` trial's `ctx.sh` throws even with it.

**`measureTriggerRate` runs as a local eval does.** Its `env` defaults to
`{ kind: "local", inherit: "none" }` and its `sandbox` to `"auto"`: each run
gets a throwaway working folder, its own throwaway HOME and a scrubbed
environment, in the sandbox, reaching only the model hosts, and it is refused
where there is no sandbox. The agent keeps its tools (`Read`, `Edit`, `Write`,
`Bash`, `Skill` by default), but they reach only that. `inherit: "all"` or
`sandbox: { dangerouslyUnsandboxed: "<why>" }` in the spec runs it on your machine. A runner you
pass in (an `evalDriver` of your own, the Codex driver) is refused unless the
spec opts out, because vigiles does not start that agent. The selection matrix
and the audit's skill-firing and gate checks, run after you say yes to
measuring, are placed the same way; the audit never opts out, so on a machine
with no sandbox it reports them as not measured.

`inherit: "all"` runs in your real HOME with your whole environment, minus the
session identity below, and never in the sandbox. It is an opt-out with its own
reason, so `VIGILES_EXPECT_SANDBOX=1` lets it run, and `sandbox: "strict"`
beside it is refused. `docker` runs each attempt in
a container so that every process it started ends before scoring; its network
stays open, so it guards the score, not your machine
([Ending every process an attempt started](evals.md#ending-every-process-an-attempt-started-docker)).

### What a child run inherits, exactly

A run vigiles starts can itself be started from inside a live agent session (an
eval launched by an agent, a harness test run from a hook). That session marks
itself in the process environment, and a child that inherits those variables
runs **as** the parent session: measured on Claude Code 2.1.292 (2026-10-07), a
child `claude -p` started with them wrote into the parent's live task list. So
**no Claude Code agent run vigiles starts (an eval trial, a harness test, a
`measureTriggerRate` trial) inherits the harness's session identity, in any
mode.** Two kinds of run do get it, because vigiles passes their environment
on as it is: your own hook or script (`runHook`, `runScript` without
`recordEgress` or `egress`), and `codex exec` under `measureTriggerRate` with
the Codex driver. Which variables are identity and which are auth is declared
by the adapter
(`runtime.runEnv`, see [port reference](api/harness-kit.md#harnessruntime-transport)).
For Claude Code the lists are in `src/adapters/claude-code/runtime.ts`.

| Run                                                  | HOME                                                                                            | Environment the child gets                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runEval` with `inherit: "none"`                     | throwaway, under the trial's folder; the `home` seed written first, then the cleaned login file | `PATH`, `LANG`, `TERM`, `LC_*`; the harness's declared auth (`runEnv.keep`); the eval's own `VIGILES_*` variables; `HOME`/`TMPDIR` set to the throwaway folder; and your CA variables, when confined. Nothing else: not `CLAUDE_CONFIG_DIR`, not `GIT_*`, `GH_TOKEN`, `SSH_*` or AWS access keys |
| `runEval` with `inherit: "all"`                      | your real HOME                                                                                  | your whole environment minus the session identity                                                                                                                                                                                                                                                |
| `runHarnessTest`, confined                           | throwaway                                                                                       | a built environment: `PATH`, a fresh `HOME` and `TMPDIR`, the mock wiring (a dummy key, and `NODE_EXTRA_CA_CERTS` naming the run's CA file; the proxy answers for the model's host)                                                                                                              |
| `runHarnessTest`, unconfined                         | throwaway                                                                                       | `PATH`, `LANG`, `TERM`, `LC_*`, `HOME`/`TMPDIR` set to the throwaway folder, and the mock wiring: no auth, no identity, nothing else                                                                                                                                                             |
| `measureTriggerRate`                                 | as `runEval` with its `env` (default `inherit: "none"`), without a `home` seed                  | as `runEval` with its `env`; with the Codex driver, your whole environment as it is                                                                                                                                                                                                              |
| `runHook` / `runScript`, your own hook               | your real HOME; with `recordEgress` or `egress`, a fresh one (the environment is built)         | your environment as it is, session identity included, minus `TMPDIR`/`TMP`/`TEMP` when confined (with `recordEgress` or `egress`: a built one, `PATH`, a fresh `HOME` and `TMPDIR`, your CA variables and the `env` you pass)                                                                    |
| `runHook` with `trusted: false`                      | the sandbox's own                                                                               | a built environment: `PATH`, a fresh `HOME` and `TMPDIR`, plus the `env` you pass (with `recordEgress` or `egress`, your CA variables too)                                                                                                                                                       |
| the free preflight of `experimental_outputStyleArms` | throwaway, empty                                                                                | `PATH`, `LANG`, `TERM`, `LC_*` and the mock wiring: no auth, no identity, nothing else                                                                                                                                                                                                           |

Your own hook with `recordEgress` or `egress` gets a built environment, so
the host's own proxy variables do not muddy what the recorder sees or the
allowlist lets through. The fresh `HOME` comes with that built environment: a hook
that reads `~/.config/<tool>` does not find it under either option.

The formatted report of a `runEval` with `inherit: "all"` ends with the line
"env: inherited your HOME and environment" and your reason, once.

In every eval row `CLAUDE_CODE_EFFORT_LEVEL` is set to the declared `effort`, or
removed when none is declared. The identity list is a list of names: a variable
the harness adds to mark its session in a later version passes through the rows
that inherit your environment until the adapter lists it. The `inherit: "none"`
and `runHarnessTest` rows do not have that gap, because they are allowlists. A run with `stubs` also
gets the stub bin folder first on `PATH`; the stubs live in a temp folder beside
the working folder, not in it.

## Preventing a model's side effects: `interceptTools`

**At the eval tier the model, not you, chooses what to do.** The sandbox limits
where its actions land; interception stops the ones you must not let run at
all, such as a `git push` to an allowed host:

```ts
import { defineEval, check } from "vigiles";

export default defineEval({
  runEval: {
    ...spec,
    trials: 5,
    // The model can DECIDE to call it; it never runs.
    interceptTools: [
      {
        tool: "Bash",
        when: { command: /git push/ },
        denyReason: "blocked in test",
      },
    ],
    checks: [check.tool("Bash", { with: { command: /git push/ }, max: 0 })],
  },
});
```

A `PreToolUse` hook denies the matched call. The `tool_use`, with its
arguments, still lands in the `Trace`, so `check.tool(name, { with })` can
assert on the attempt. The model is told the call was blocked, not that it
succeeded.

- **Sound for:** "did the agent attempt X?": safety gates, approval checks, "no
  paid call", "no push to the wrong branch".
- **Not for:** stubbing a tool to return a fake success so a multi-step flow
  continues. The model sees a block, so a sequence that needs the real result
  breaks.

Testing that an enforcement gate holds under a prompt that asks the agent to
skip it is `check.tool(..., { max: 0 })` plus `check.output` in a `runEval`'s
`checks`. The worked example is
[`examples/harness/dogfood/adversarial-gate.eval.mjs`](../examples/harness/dogfood/adversarial-gate.eval.mjs).

## Does vigiles send my code anywhere?

**No.** The sections above are about code you are testing; this one is about
what vigiles itself sends.

| What you run                             | What leaves your machine                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vigiles lint`                           | **Nothing of its own.** It resolves rule names by loading your linter configs and asking the linter binaries already installed, so whatever those configs do, they do here as in your own lint script.                                                                   |
| `vigiles audit` (default)                | **Nothing.** It runs none of your repo's code; it only asks your own `git`, `npm` and `claude` for their versions, offline.                                                                                                                                              |
| `vigiles audit` + measure consent        | It starts **your own** MCP servers and spends **your own** model quota. Both are asked at a terminal on every run and never taken headless.                                                                                                                              |
| `vigiles test` (unit and scripted tiers) | **Nothing.** No model, no key: the mock runs locally. With `--changed` on a pull request whose base is missing from the clone, it may `git fetch` that base from your own remote. On a GitHub-hosted runner it may run `apt-get` to install the sandbox (see [CI](#ci)). |
| `vigiles eval`                           | It drives **your own** `claude` CLI, so your content reaches Anthropic as it does when you use Claude Code yourself, under your account and terms. No third party.                                                                                                       |

There is **no telemetry, no analytics, no usage reporting, and no licence or
version check**, and vigiles ships no HTTP client. Its runtime dependencies are:

- **parsers and matchers:** `@ast-grep/napi`, `@vscode/tree-sitter-wasm`,
  `@iarna/toml`, `@decimalturn/toml-patch`, `js-yaml`, `markdown-it`,
  `mvdan-sh`, `glob`, `minimatch`, `cosmiconfig`, `ci-info`, `typescript`;
- **libraries for its own code:** `effect`, `remeda`, `ts-essentials`, `zod`,
  and `pako` (compression, used to compare texts for near-duplicates);
- **process runners:** `tinyexec`, and `nypm`, which `init` uses to run **your
  own** package manager when it installs the devDependency;
- **the sandbox:** `@anthropic-ai/sandbox-runtime` and `@vscode/ripgrep`.

The sandbox runtime opens no connection of its own: its proxies carry only the
sandboxed process's traffic, and only to hosts vigiles allowed. `@vscode/ripgrep`
installs a prebuilt binary from an npm package for your platform, so installing
vigiles reaches only your npm registry.

The only `fetch` in vigiles's own source is a reachability check it sends
**from inside** a container or sandbox before an eval's first trial, to the
hosts that eval needs. `audit` and `lint` never reach it. Where a command uses
the network otherwise, it is through your own tools: `init` runs your package
manager, and `audit --compare` and `test --changed` may `git fetch` the base
commit from your own remote.

So the free tier works inside an air-gapped or egress-restricted network, and
nothing you scan is sent to us: there is no service, only a CLI on your machine.

## Host confinement in depth: what's isolated, what's recorded

The sections above cover each piece. This is the summary of what the sandbox
isolates and what it only records.

| Run kind                                                          | Write outside its folders | Delete its start folder | Read `~/.ssh` and other credential files | Sees your environment      | Network                   | Outlives Ctrl-C                            |
| ----------------------------------------------------------------- | ------------------------- | ----------------------- | ---------------------------------------- | -------------------------- | ------------------------- | ------------------------------------------ |
| your own hook, sandbox                                            | no                        | no (yes with `cwd`)     | no                                       | yes                        | no (allowlist on request) | no (macOS: a `setsid` child can)           |
| foreign hook (`trusted: false`)                                   | no                        | no                      | no                                       | no                         | no                        | no                                         |
| battery over a hook command                                       | no                        | no                      | no                                       | yes (`trusted: false`: no) | no                        | no                                         |
| inline harness test, sandbox                                      | no                        | throwaway copy only     | no                                       | no                         | the local mock only       | no                                         |
| inline harness test, no sandbox                                   | yes                       | throwaway copy only     | yes                                      | no                         | open                      | a direct child: no; its children: they can |
| eval, `inherit: "none"`, model hosts known                        | no                        | trial copy only         | no                                       | auth only                  | model hosts only          | no                                         |
| eval, `inherit: "none"`, opted out (`{ dangerouslyUnsandboxed }`) | yes                       | trial copy only         | yes                                      | auth only                  | open                      | a direct child: no; its children: they can |
| eval or `measureTriggerRate`, `inherit: "all"`                    | yes                       | throwaway copy only     | yes                                      | yes                        | open                      | a direct child: no; its children: they can |
| a hook or script without a sandbox (`{ dangerouslyUnsandboxed }`) | yes                       | yes                     | yes                                      | yes                        | open                      | a direct child: no; its children: they can |

**Isolated:** writes outside the writable folders, credential files, direct
network, and (for foreign code, harness tests and evals) your environment
variables. **Recorded:** files written in the writable folders
(`r.filesWritten`), dangerous paths created there (`createdDangerous`), and
every request through the proxy (`r.egress`).

**Cost.** A confined `runHook` takes about a third of a second more than a
direct one, and a deny adds one canary spawn. Raise tight `timeoutMs` values.
The battery runs every case in one sandbox, so a case costs a few milliseconds.

## Limits

- **Reads are open except the credential files.** A hook can read
  `~/proj/.env`. Under the default network it cannot send it anywhere; an
  allowed host can receive it.
- **The allowlist matches exact hosts,** through clients that honour the proxy.
- **The canary has a gap:** a guard that fails under the sandbox only on
  dangerous input still reads `blocked` ([When vigiles cannot tell](#when-vigiles-cannot-tell)).
- **Absent dangerous paths in a `cwd`** can be created, and the result lists them in
  `createdDangerous`.
- **macOS:** a process that calls `setsid` can outlive the run, and a hook that
  reads a secret from the Keychain cannot, inside the sandbox. Pass the secret
  by environment, or run that hook with `sandbox: { dangerouslyUnsandboxed }`.
- **A compiled hook in the battery runs in-process,** as trusted code: it is
  your own module, imported into the test.
- **No CPU, memory or process-count limits.** A confined run is bounded only
  by its timeout and the deadline; inside that time it can use all the CPU and
  memory your user can, or start processes until the machine says no.
- **Inherited Unix sockets.** srt blocks creating new Unix sockets on Linux
  (x64 and arm64) but cannot stop a process from using a socket descriptor it
  inherited or was handed (`SCM_RIGHTS`). On macOS, Seatbelt filters Unix
  sockets by path.
- **Some runs never use the sandbox:** an eval or `measureTriggerRate` with
  `inherit: "all"` or `sandbox: { dangerouslyUnsandboxed }`, one with a runner you pass in (only
  with that opt-out), the audit's live MCP check, and, when you opt in, a Codex
  eval (`VIGILES_UNCONFINED_CODEX_EVAL`, #1078) and `ctx.sh` with
  `unconfinedSh` (#1079). Each runs on your machine with your environment.
- **This is not a kernel boundary.** It defends against careless or malicious
  plugin code, not a kernel exploit. On Linux it relies on the same
  unprivileged user namespaces as rootless Docker.

## See also

- [`harness-testing.md`](harness-testing.md): the three tiers and where the
  sandbox sits in each.
- [`api/README.md`](api/README.md#picking-a-runner): `interceptTools` and
  `check.tool(..., { max: 0 })` in the testing API.
- [`evals.md`](evals.md): the eval environments, `home` seeds and auth.
