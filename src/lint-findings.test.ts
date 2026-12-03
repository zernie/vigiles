/**
 * The run's finding ledger: the totals are a fold over the recorded lines, a
 * silent run records without printing, and outside a run nothing is recorded.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  emitFatal,
  emitFinding,
  findingTotals,
  markFor,
  recordFinding,
  summaryLine,
  withFindingLedger,
  countsByKind,
} from "./lint-findings.js";

test("totals fold the lines' counts by kind; unchecked is not a finding", () => {
  const t = findingTotals([
    { rule: "r", kind: "error", message: "a", count: 1 },
    { rule: "r", kind: "warning", message: "b", count: 3 },
    { rule: "r", kind: "unchecked", message: "c", count: 2 },
  ]);
  // Guards: a line carrying a count adds that count.
  assert.deepEqual(t, {
    findings: 4,
    errors: 1,
    warnings: 3,
    unchecked: 2,
    fatal: 0,
  });
});

test("the summary shows the unchecked bucket only when there is one", () => {
  const none = { findings: 0, errors: 0, warnings: 0, unchecked: 0, fatal: 0 };
  assert.doesNotMatch(summaryLine(none, 0), /not checked/);
  assert.match(summaryLine({ ...none, unchecked: 2 }, 0), /2 not checked/);
});

test("a silent run records every finding and prints none", async () => {
  const printed: string[] = [];
  const log = console.log;
  console.log = (m?: unknown) => printed.push(String(m));
  try {
    const { findings } = await withFindingLedger(() => {
      emitFinding({ rule: "r", kind: "error", message: "x" }, { silent: true });
      emitFinding(
        { rule: "r", kind: "warning", message: "y" },
        { silent: false },
      );
      recordFinding({ rule: "r", kind: "warning", message: "z" }, 4);
      return Promise.resolve(undefined);
    });
    // Guards: --json reads the same list the log prints from.
    assert.equal(findingTotals(findings).findings, 6);
    // Guards: the glyph comes from the kind, so a printed ⚠ is a warning.
    assert.deepEqual(printed, [`  ${markFor("warning")} y`]);
  } finally {
    console.log = log;
  }
});

test("outside a lint run a finding is printed, not recorded", async () => {
  const log = console.log;
  console.log = () => undefined;
  try {
    emitFinding(
      { rule: "r", kind: "error", message: "stray" },
      { silent: false },
    );
  } finally {
    console.log = log;
  }
  const { findings } = await withFindingLedger(() => Promise.resolve(0));
  assert.equal(findings.length, 0);
});

test("a fatal result is recorded apart: never a finding, always in the summary", async () => {
  const log = console.log;
  console.log = () => undefined;
  try {
    const { findings, fatal } = await withFindingLedger(() => {
      emitFatal("tampered", { silent: false });
      return Promise.resolve(undefined);
    });
    const totals = findingTotals(findings, fatal);
    // Guards: a fatal result has no rule and no level, so it is no finding…
    assert.equal(totals.findings, 0);
    // Guards: …and the summary still accounts for its `✗` line.
    assert.match(summaryLine(totals, 2), /1 fatal/);
  } finally {
    console.log = log;
  }
});

test("a grouped line keeps each item's own severity: one count per kind present", () => {
  // Guards: an override that sets one surface to error and another to warn
  // counts one error and one warning, not two errors.
  assert.deepEqual(countsByKind([{ sev: "error" }, { sev: "warn" }]), [
    { kind: "error", count: 1 },
    { kind: "warning", count: 1 },
  ]);
  assert.deepEqual(countsByKind([{ sev: "warn" }, { sev: "warn" }]), [
    { kind: "warning", count: 2 },
  ]);
  assert.deepEqual(countsByKind([]), []);
});
