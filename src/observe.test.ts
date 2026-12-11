import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  appendObservation,
  readObservations,
  observationsOfKind,
  formatObservation,
  formatLedgerSummary,
  summarizeObservations,
  OBSERVE_VERSION,
  LEDGER_FILE,
  type ObservationRecord,
} from "./observe.js";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(resolve(tmpdir(), "testbud-observe-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("observe ledger", () => {
  it("append stamps v + ts and round-trips through read", () => {
    const cwd = tmp();
    appendObservation(
      {
        kind: "hook",
        event: "PreToolUse",
        decision: "deny",
        rule: "no-force-push",
        cmd: "git push -f",
      },
      cwd,
    );
    appendObservation(
      { kind: "skill", name: "commit-helper", fired: true },
      cwd,
    );

    const records = readObservations(cwd);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      v: OBSERVE_VERSION,
      kind: "hook",
      decision: "deny",
    });
    expect(typeof records[0].ts).toBe("string");
    expect(records[1]).toMatchObject({
      kind: "skill",
      name: "commit-helper",
      fired: true,
    });
  });

  it("appends (never truncates) across calls", () => {
    const cwd = tmp();
    appendObservation(
      { kind: "eval", name: "trigger-rate", metric: "recall", value: 0.55 },
      cwd,
    );
    appendObservation(
      { kind: "eval", name: "trigger-rate", metric: "precision", value: 0.9 },
      cwd,
    );
    expect(readObservations(cwd)).toHaveLength(2);
  });

  it("reads an empty/absent ledger as []", () => {
    expect(readObservations(tmp())).toEqual([]);
  });

  it("tolerates a torn/malformed line instead of throwing", () => {
    const cwd = tmp();
    mkdirSync(resolve(cwd, ".testbud"), { recursive: true });
    const good = formatObservation({
      v: 1,
      ts: "t",
      kind: "skill",
      name: "a",
      fired: true,
    });
    // a half-written line + a non-record json line between two good records
    writeFileSync(
      resolve(cwd, ".testbud", LEDGER_FILE),
      good + '{"kind":"hook"' + "\n" + "42\n" + good,
    );
    const records = readObservations(cwd);
    expect(records).toHaveLength(2);
    expect(records.every((r) => r.kind === "skill")).toBe(true);
  });

  it("observationsOfKind narrows to one kind", () => {
    const records: ObservationRecord[] = [
      { v: 1, ts: "t", kind: "hook", event: "PreToolUse", decision: "allow" },
      { v: 1, ts: "t", kind: "skill", name: "x", fired: false },
      { v: 1, ts: "t", kind: "skill", name: "y", fired: true },
    ];
    const skills = observationsOfKind(records, "skill");
    expect(skills.map((s) => s.name)).toEqual(["x", "y"]);
  });

  it("append is best-effort — an unwritable cwd does not throw", () => {
    // a path whose parent is a file, so mkdir/append fail; append must swallow it
    const cwd = tmp();
    writeFileSync(resolve(cwd, "afile"), "x");
    expect(() => {
      appendObservation(
        { kind: "skill", name: "z", fired: true },
        resolve(cwd, "afile"),
      );
    }).not.toThrow();
  });

  it("says what the eval numbers can REACH — the lock, not the ledger", () => {
    // 🔴 The product's own author could not tell the lock from the cache, which
    // is the strongest evidence a discoverability defect can have. Measured on
    // his repo: 105 eval entries in a gitignored ledger, ZERO committed locks,
    // and not one line anywhere saying so. The summary already printed
    // `105 eval` — a number with no meaning attached, which is how it stayed
    // invisible. The CONSEQUENCE is the sentence; the counts are its evidence.
    const evals: ObservationRecord[] = [
      { v: 1, ts: "t", kind: "eval", name: "trigger", metric: "recall", value: 0.9 }, // prettier-ignore
      { v: 1, ts: "t", kind: "eval", name: "trigger", metric: "recall", value: 0.8 }, // prettier-ignore
    ];
    const hooksOnly: ObservationRecord[] = [
      { v: 1, ts: "t", kind: "hook", event: "PreToolUse", decision: "allow" },
    ];

    // FIRES: evals recorded, no lock committed.
    const fired = formatLedgerSummary(evals, 0);
    expect(fired).toMatch(/CI cannot verify any eval result/);
    expect(fired).toMatch(/2 eval run\(s\)/);
    expect(fired).toMatch(/eval-locks/);

    // QUIET: no evals at all — nothing to say.
    expect(formatLedgerSummary(hooksOnly, 0)).not.toMatch(/CI cannot verify/);
    // QUIET: a lock exists — the fix is done, so it must stop nagging.
    expect(formatLedgerSummary(evals, 2)).not.toMatch(/CI cannot verify/);
    // QUIET: a caller that did not look for locks says nothing rather than
    // accusing a repo of a state it never checked.
    expect(formatLedgerSummary(evals)).not.toMatch(/CI cannot verify/);
    // …and the rest of the summary is unchanged in every case.
    expect(formatLedgerSummary(evals, 2)).toMatch(/by kind: 2 eval/);
  });

  it("formatLedgerSummary is empty for no records, and summarizes otherwise", () => {
    expect(formatLedgerSummary([])).toBe("");
    const records: ObservationRecord[] = [
      {
        v: 1,
        ts: "t",
        kind: "hook",
        event: "PreToolUse",
        decision: "deny",
        rule: "no-force-push",
        reason: "force-push blocked",
      },
      {
        v: 1,
        ts: "t",
        kind: "agent",
        name: "reviewer",
        tool: "Bash",
        allowed: false,
        reason: "outside contract",
      },
      { v: 1, ts: "t", kind: "skill", name: "commit-helper", fired: true },
      { v: 1, ts: "t", kind: "hook", event: "PreToolUse", decision: "allow" },
    ];
    const out = formatLedgerSummary(records);
    expect(out).toContain("4 records");
    expect(out).toContain("2 hook");
    expect(out).toContain("recent denials (2)");
    expect(out).toContain("no-force-push");
    expect(out).toContain("reviewer → Bash");
    // an allow is counted but never listed as a denial
    expect(out).not.toContain("allow:");
  });

  it("summarizeObservations is undefined for empty, structured otherwise", () => {
    expect(summarizeObservations([])).toBeUndefined();
    const records: ObservationRecord[] = [
      {
        v: 1,
        ts: "t",
        kind: "hook",
        event: "PreToolUse",
        decision: "deny",
        rule: "no-force-push",
        reason: "force-push blocked",
      },
      {
        v: 1,
        ts: "t",
        kind: "agent",
        name: "reviewer",
        tool: "Bash",
        allowed: false,
        reason: "outside contract",
      },
      { v: 1, ts: "t", kind: "hook", event: "PreToolUse", decision: "allow" },
    ];
    const s = summarizeObservations(records);
    expect(s?.total).toBe(3);
    expect(s?.denials).toBe(2);
    expect(s?.counts).toEqual([
      { kind: "hook", count: 2 },
      { kind: "agent", count: 1 },
    ]);
    expect(s?.recentDenials).toEqual([
      { label: "hook no-force-push", reason: "force-push blocked" },
      { label: "reviewer → Bash", reason: "outside contract" },
    ]);
  });

  it("formatObservation is one newline-terminated JSON line", () => {
    const line = formatObservation({
      v: 1,
      ts: "t",
      kind: "skill",
      name: "a",
      fired: true,
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.trimEnd().includes("\n")).toBe(false);
    expect(JSON.parse(line)).toMatchObject({ kind: "skill" });
  });
});
