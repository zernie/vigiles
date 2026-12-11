/**
 * `testbud init` installs and prints with the repo's own package manager (#753): the
 * generated workflow's install step and the "run X to fetch it" line, one fixture per
 * manager, through the CLI. `--no-plugin` keeps init from running an install.
 */
import { describe, expect, test } from "vitest";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { load } from "js-yaml";
import { tmpdir } from "node:os";
import { runCliInProcess } from "./host/cli-in-process.io.js";
import { adapterForInstructionFile } from "./adapter-registry.js";

/**
 * These repos hold no harness's own file, and a headless init never guesses
 * one (#1025); the package manager, not the harness, is under test here.
 */
const harnessFlag = `--harness=${adapterForInstructionFile("CLAUDE.md")?.name ?? ""}`;

interface Fixture {
  readonly files: Readonly<Record<string, string>>;
  readonly packageManager?: string;
}

/** Run `init --no-plugin` in a repo with these files; the workflow text and stdout. */
async function initIn(
  fixture: Fixture,
): Promise<{ workflow: string; stdout: string }> {
  const dir = mkdtempSync(join(tmpdir(), "testbud-ci-install-"));
  try {
    const pkg = {
      name: "demo",
      ...(fixture.packageManager === undefined
        ? {}
        : { packageManager: fixture.packageManager }),
    };
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
    Object.entries(fixture.files).forEach(([name, text]) => {
      writeFileSync(join(dir, name), text);
    });
    const { stdout } = await runCliInProcess(
      ["init", "--no-plugin", harnessFlag],
      {
        cwd: dir,
      },
    );
    const workflow = readFileSync(
      join(dir, ".github/workflows/testbud.yml"),
      "utf-8",
    );
    return { workflow, stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SETUP_NODE = '          node-version: "lts/*"\n';
const COREPACK = "      - run: npm install -g corepack && corepack enable\n";

interface ManagerCase {
  readonly name: string;
  readonly fixture: Fixture;
  readonly steps: string;
  readonly fetch: string;
}

/** One fixture per manager: the steps both jobs run, and the fetch command init prints. */
const MANAGER_CASES: readonly ManagerCase[] = [
  {
    name: "pnpm",
    fixture: { files: { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" } },
    steps: `${COREPACK}      - run: pnpm install --frozen-lockfile\n`,
    fetch: "pnpm install",
  },
  {
    name: "Yarn (yarn.lock): corepack, nypm's frozen flag",
    fixture: { files: { "yarn.lock": "# yarn lockfile v1\n" } },
    steps: `${COREPACK}      - run: yarn install --immutable\n`,
    fetch: "yarn install",
  },
  {
    name: "Yarn Berry (packageManager yarn@4): --immutable",
    fixture: {
      packageManager: "yarn@4.5.0",
      files: { "yarn.lock": "__metadata:\n  version: 8\n" },
    },
    steps: `${COREPACK}      - run: yarn install --immutable\n`,
    fetch: "yarn install",
  },
  {
    name: "bun",
    fixture: { files: { "bun.lock": "{}" } },
    steps:
      "      - uses: oven-sh/setup-bun@v2\n      - run: bun install --frozen-lockfile\n",
    fetch: "bun install",
  },
  {
    name: "the packageManager field wins over a disagreeing lockfile",
    fixture: {
      packageManager: "pnpm@9.15.0",
      files: { "package-lock.json": "{}" },
    },
    steps: `${COREPACK}      - run: pnpm install --frozen-lockfile\n`,
    fetch: "pnpm install",
  },
];

describe("init uses the repo's package manager", () => {
  test("npm (package-lock.json only): the install step is the unchanged `npm install`", async () => {
    const { workflow, stdout } = await initIn({
      files: { "package-lock.json": "{}" },
    });
    // Guards: both jobs' install steps are byte-identical to before #753.
    const step = `${SETUP_NODE}      - run: npm install\n`;
    expect(workflow.split(step)).toHaveLength(3);
    expect(workflow).not.toMatch(/frozen|immutable|corepack/);
    expect(stdout).toContain("run `npm install` to fetch it");
  });

  test("no lockfile and no packageManager field: npm, as before", async () => {
    const { workflow, stdout } = await initIn({ files: {} });
    expect(workflow).toContain(`${SETUP_NODE}      - run: npm install\n`);
    expect(stdout).toContain("run `npm install` to fetch it");
  });

  test.each(MANAGER_CASES)("$name", async ({ fixture, steps, fetch }) => {
    const { workflow, stdout } = await initIn(fixture);
    // The harness job and the eval-check job both install this way.
    expect(workflow.split(`${SETUP_NODE}${steps}`)).toHaveLength(3);
    expect(workflow).not.toContain("run: npm install\n");
    expect(stdout).toContain(`run \`${fetch}\` to fetch it`);
    expect(stdout).not.toMatch(/(?<!p)npm install/); // "pnpm install" contains "npm install"
  });
});

/** Every file under `root`, relative, with its bytes. */
function filesUnder(root: string): ReadonlyMap<string, string> {
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  return new Map(
    entries
      .filter((e) => e.isFile())
      .map((e) => {
        const abs = join(e.parentPath, e.name);
        return [relative(root, abs), readFileSync(abs, "utf-8")] as const;
      }),
  );
}

describe("init --ci-only writes the gate and leaves the package alone (#1162)", () => {
  test("package.json and the lockfile stay byte-identical; the workflow pins no version", async () => {
    const dir = mkdtempSync(join(tmpdir(), "testbud-ci-only-"));
    try {
      writeFileSync(join(dir, "package.json"), '{"name":"demo"}\n');
      writeFileSync(join(dir, "package-lock.json"), '{"lockfileVersion":3}\n');
      const before = filesUnder(dir);
      const { stdout, exitCode } = await runCliInProcess(
        ["init", "--ci-only", harnessFlag],
        { cwd: dir },
      );
      expect(exitCode).toBe(0);
      const after = filesUnder(dir);
      // Guards: `npm ci` keeps passing, because neither file changed.
      expect(after.get("package.json")).toBe(before.get("package.json"));
      expect(after.get("package-lock.json")).toBe(
        before.get("package-lock.json"),
      );
      // Guards: the gate is the workflow plus the config it reads.
      const workflow = join(".github", "workflows", "testbud.yml");
      expect(after.has(workflow)).toBe(true);
      expect(after.has(".testbudrc.json")).toBe(true);
      // Guards: the Action resolves the version, so no step pins one.
      const parsed: unknown = load(after.get(workflow) ?? "");
      expect(JSON.stringify(parsed)).not.toContain('"version"');
      // Guards: the printed commit names every file the run wrote.
      const commit = stdout.split("\n").find((l) => l.includes("git add "));
      const named = commit?.split("git add ")[1]?.split(" && ")[0]?.split(" ");
      const written = [...after.keys()].filter(
        (f) => before.get(f) !== after.get(f),
      );
      expect(new Set(named)).toEqual(new Set(written));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
