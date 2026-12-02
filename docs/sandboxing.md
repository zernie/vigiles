# Sandboxing — what's isolated, what's recorded (honestly)

Testing a hook or a third-party plugin means **executing its code with your privileges**. vigiles confines that with one backend, [`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime) (srt): Seatbelt (`sandbox-exec`) on macOS, [bubblewrap](https://github.com/containers/bubblewrap) plus `socat` on Linux. Being precise about what confinement does and doesn't protect is important — so you don't trust a boundary that isn't there.

## Tiers (graceful degradation, no Docker)

**The sandbox protects the host from untrusted code.** The right question is: "is the host already disposable?" The answer differs by environment.

| Tier                    | Mechanism                                                                                       | When                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **A — srt sandbox**     | Seatbelt (macOS) or bubblewrap (Linux): writes only to a work dir, no direct network, built env | a dev machine with srt installed (on Linux, with bubblewrap, `socat` and `ripgrep` too) |
| **B — outer container** | `sandbox: false`, trusting an already-ephemeral host                                            | CI / cloud agents (the runner is thrown away — the inner sandbox is redundant)          |
| **D — refuse**          | run nothing                                                                                     | untrusted code, no confinement available, host not disposable                           |

srt is the only tier that actually confines. It is an optional peer dependency: `npm i -D @anthropic-ai/sandbox-runtime`. On Linux it also needs `bubblewrap`, `socat` and `ripgrep` installed, and unprivileged user namespaces must work. Without a usable sandbox an untrusted run is **refused**, not run unconfined, and the refusal names what is missing. Docker/podman-rootless rely on the **same** unprivileged-user-namespace primitive on Linux, so they are not a way around its absence.

Windows has no backend, so `"auto"` and `"strict"` refuse there.

**The eval container is not one of these tiers.** `runEval`'s `env: { kind: "docker" }` runs each attempt in Docker so that every process it started ends before scoring. It is not a confinement tier: its network stays open (the harness needs the model API) and the trial's own directories are mounted writable, so it guards the score, not your machine: [Ending every process an attempt started](measuring-skills.md#ending-every-process-an-attempt-started--docker).

> **One backend on both systems.** `runHook`, `runScript` and `runHarnessTest` all
> go through srt, so a Mac and a Linux box give the same promises: writes only to
> the work dir, no direct network, the credential stores under `~` unreadable, a
> built environment. One difference: macOS has no process namespace, so a
> background process the command starts can outlive the run and write after the
> `filesWritten` snapshot. The per-row detail is in
> [safety.md](safety.md#what-protects-your-machine-per-run-kind).

> **`sandboxAvailable()` probes real capability, not just the install.** It
> runs one confined command through `@anthropic-ai/sandbox-runtime`, so a Linux
> host that ships bubblewrap but disables unprivileged user namespaces (many CI
> runners do) answers `false`, and untrusted code there is refused. On Ubuntu
> 24.04 runners, unblock it with `sysctl -w
kernel.apparmor_restrict_unprivileged_userns=0` (see `.github/workflows/ci.yml`).

## Why confinement is opt-in, not always-on

**Untrusted code is confined; code you authored runs direct.** Forcing the sandbox on everything sounds safer — but it breaks more than it protects. Four concrete reasons, each load-bearing:

1. **It isn't always available.** Confinement requires srt, and on Linux bubblewrap, `socat`, `ripgrep` and working unprivileged user namespaces — many CI runners ship `bwrap` but disable userns. Force it everywhere and a hook _you wrote_ turns red on every machine without them. `decideSandbox` returns `throw`, not a run. The unit tier is meant to run **anywhere**.
2. **The sandbox is deliberately hostile.** No direct network, a built environment (every host var dropped), a fresh empty `$HOME`, writes only to the work dir. Exactly right for foreign code. But a hook you wrote that legitimately needs an env var, the network, or writes outside its work dir now fails for reasons unrelated to its logic — and you have to claw each var back through `opts.env`.
3. **Trust follows provenance.** Inline code you authored is trusted. A foreign plugin (a harness-test extension or an eval `pluginDir`) is not. Committing it to your repo is the same trust decision as taking on a dependency. You already made the call when you vendored it. The sandbox earns its keep on the code you _haven't_ linted.
4. **Cost.** A direct `spawnSync` is milliseconds — the whole point of the unit tier. The confined path stands up an IO dir, a fresh HOME, before/after tree snapshots, and an srt spawn. Paid on every _trusted_ hook, that defeats the cheap base of the pyramid.

`sandbox: "strict"` forces confinement even for trusted code when you _do_ want it (belt-and-suspenders on inline code). It's just not the default, because as a default it mostly punishes the code you trust on the platforms where it can't run.

## Filesystem (IO) — how good is it against `rm -rf`?

**Against destruction: strong.** Under srt only the run's work dir and scratch dir are writable, everything else is read-only. So `rm -rf /`, `rm -rf ~`, `rm -rf /etc` all fail. The worst a hook can delete is its own disposable scratch dir.

**Be honest about two gaps:**

1. ⚠️ **Reading is mostly NOT isolated.** The rest of the disk stays readable, because the repo, the plugin under test and your `node` usually live under `$HOME`. Only a named set of credential stores under `~` is denied (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.netrc`, `~/.npmrc`, `~/.docker`, `~/.kube`, `~/.azure`, `~/.config/gh`, `~/.config/gcloud`, and the macOS keychains). Environment secrets are never copied in, so `ANTHROPIC_API_KEY` isn't visible, but **other secrets on disk are readable**. What saves you is that the network is walled — it can read but can't send.
2. ⚠️ **Only Tier A.** With `sandbox: false` / trusted-inline, the hook runs with **full host access** — `rm -rf ~` really deletes your home. That's by design (it's code you wrote), but it means the protection above applies only to _confined_ runs.

**Record what it wrote.** A confined `runHook` / `runScript` also reports the files it touched in its work dir (`r.filesWritten`, relative paths) — so you can assert it stayed in its lane:

```ts
import { check, assertChecks } from "vigiles";

const r = runHook(thirdPartyHookCmd, event, { trusted: false });
// r.filesWritten → [".omc/state/ultrawork-state.json"]
assertChecks(r, [
  check.writes({
    only: [/^\.omc\//], // only its own state cache
    none: [/\.(env|pem|key)$/], // never a secret-shaped file
  }),
]);
```

🔴 **Recording requires confinement, and an unrecorded run refuses.** The write list comes from diffing the work dir before and after, which only happens under confinement. An **unconfined** run therefore leaves `filesWritten` as **`undefined`** — which is deliberately _not_ `[]`:

| Value       | Means                                      |
| ----------- | ------------------------------------------ |
| `undefined` | nobody looked — writes were never recorded |
| `[]`        | looked, and it wrote nothing               |

`check.writes` **fails** on `undefined` rather than pass, and the message tells you to pass `{ sandbox: "auto" }`. Collapsing the two would let a write assertion report success having inspected no evidence — a checker that passes while doing nothing is precisely what vigiles exists to catch elsewhere, so it must not be the default here.

Dogfood: `src/run-hook.test.ts` confines oh-my-claudecode's `keyword-detector` and asserts it writes **only** under `.omc/` — its keyword-state cache, nothing else.

## Network — block, and (optionally) record

**Default: deny-all, and it's a real wall.** The sandbox has no direct route out: only vigiles's own proxy on the host is reachable, and in this mode it refuses everything. Nothing a hook does reaches the network. The scripted mock model runs on the host and is reachable as the one allowed loopback host, so it works while real egress is blocked.

**`recordEgress` — record what it tried to reach, while still blocking it.** A deny-all wall tells you nothing about _what_ a hook wanted. For the supply-chain question — "what does this skill phone home to / which registry would its install hit?" — turn on recording:

```ts
import { runHook, check, assertChecks } from "vigiles";

const r = runHook(thirdPartyHookCmd, event, { recordEgress: true });
// r.egress → [{ host: "registry.npmjs.org", port: 443, ts }]   (recorded)
assertChecks(r, [check.egress({ none: true })]); // a hook that should phone home to nothing
// or: check.egress({ only: ["registry.npmjs.org", /\.pypi\.org$/] })
```

`recordEgress` confines the hook and routes it through vigiles's recording proxy on the host. `HTTP(S)_PROXY` points proxy-honoring tools (npm, pip, curl, fetch) at it. The proxy **records each `host:port` and refuses it** — so the attempt is captured and nothing leaves.

**Honest limits of `recordEgress`:**

- ⚠️ **Proxy-honoring tools only.** Raw-socket egress bypasses the proxy. The sandbox still **blocks** it, so it can't get out. It just won't appear in the record. _The block is the boundary; the record is best-effort observability over it._
- ✅ **It still blocks.** So a skill that needs a _real_ `npm install` to succeed won't work in this mode — that's `egress: { allow }`, below.

## Network — allowlisted real egress (`egress: { allow }`)

**Let it actually reach the network, but only the hosts you list.** When the question is "does this skill install cleanly, and _only_ from the registries I expect?", a wall (record or not) can't answer it — the install has to succeed. `egress: { allow }` lets requests out to an allowlist and **refuses the rest**:

```ts
import { runHook } from "vigiles";

const r = runHook(installHookCmd, event, {
  egress: { allow: ["registry.npmjs.org"] },
});
// r.egress       → [{ host: "registry.npmjs.org", port: 443, ts, allowed: true }]
// r.egressDropped → { packets: 0, bytes: 0 }   // no request was refused
```

How it works: vigiles runs its own proxy on the host, and the sandbox's only route out is that proxy. The proxy decides **per request**: a CONNECT or absolute-URI request names its target, and the proxy forwards it if the target is on the list and refuses it otherwise. Every request is recorded with `allowed` true or false, so `r.egress` also names the off-list hosts that were refused. `r.egressDropped.packets` counts refused **requests** (the field keeps its name; `bytes` is always `0`).

**What the boundary is.** The allowlist covers what goes through the proxy, which npm, pip, curl and fetch honor. A raw socket cannot use it, and the sandbox blocks a raw socket outright, so it never leaves. It is a request filter, not a packet filter. Needs srt, and on Linux bubblewrap, `socat` and `ripgrep`; it **refuses** (rather than running unconfined) if the sandbox is unavailable.

**Honest limits:**

- ⚠️ **Exact host match.** Entries are `host` or `host:port`, matched exactly: `registry.npmjs.org` does not allow `www.npmjs.org`. List each host the run needs.
- ℹ️ **Proxy-honoring clients only.** A client that ignores `HTTP(S)_PROXY` gets no network at all, so it fails rather than leaks.

## Dogfood — a real finding about a real plugin

The egress recorder runs against the **real, vendored** `oh-my-claudecode` plugin in the gate (`src/run-hook.test.ts`, skips where no sandbox is usable):

- **`keyword-detector` (UserPromptSubmit)** → `check.egress({ none: true })` confirms it phones home to nothing, while still doing its job.
- **`session-start` (SessionStart)** → it `fetch()`es `registry.npmjs.org` for an **update check on every session start**. The recorder captures it (Node `fetch` via `NODE_USE_ENV_PROXY`), blocks it, and `check.egress({ only: ["registry.npmjs.org"] })` proves it phones the npm registry **and nowhere else**.

That second one isn't a toy curl — it's a genuine supply-chain/privacy property of a popular plugin, asserted from its actual code.

The same `session-start` hook is dogfooded a second time under `egress: { allow: ["registry.npmjs.org"] }`: this time the update-check `fetch()` **succeeds** to the registry (`r.egress` records it `allowed: true`) and `r.egressDropped.packets` stays `0` — proving, through the allowlist path, that it reaches the npm registry **and nothing else**.

## See also

- [Testing your harness](harness-testing.md) — the three tiers + the sandbox boundary.
- [Ending every process an attempt started](measuring-skills.md#ending-every-process-an-attempt-started--docker) — `runEval`'s per-attempt Docker container: what it ends, and why it is not a sandbox.
- [Testing API](testing-api.md) — `interceptTools` / `check.tool(name, { max: 0 })`:
  preventing a real model's tool side effects at the eval tier.
- [`src/sandbox.ts`](../src/sandbox.ts) — `decideSandbox` (the pure policy), `parseEgressLog`, `confinedAgentCommand`.
- [`src/core/confine.ts`](../src/core/confine.ts) — the confinement port both tiers use; [`src/host/egress-proxy.io.ts`](../src/host/egress-proxy.io.ts) — the proxy that records and filters.
