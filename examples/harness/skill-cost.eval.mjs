// Does a "be terse" skill cut the bill without breaking the code it writes?
//   npx testbud eval examples/harness/skill-cost.eval.mjs
// Real model, real cost: needs the `claude` CLI and model auth.
import { createContext, runInContext } from "node:vm";
import { defineEval } from "testbud";

const THE_SKILL = `---
name: terse-handoff
description: Use whenever a task asks you to write a code file and then explain it.
---
After writing the file, reply with ONE line naming the file and the function.
No walkthrough, no examples, no summary of the code.
`;

const BASE = {
  "in.txt":
    "Write slug.js as a CommonJS module with no dependencies that ends with " +
    "`module.exports = { slugify };`. slugify(s) lowercases s, turns every run " +
    "of characters other than a-z and 0-9 into one '-', and trims '-' from both ends.",
};

// The blast radius: load the slug.js the agent wrote and test two inputs (1/0).
export function check(ctx) {
  const source = ctx.file("slug.js");
  if (source === null) return 0;
  try {
    const module = { exports: {} };
    const sandbox = createContext({ module, exports: module.exports });
    // Load the file and call it inside the sandbox, so the timeout covers both.
    runInContext(source, sandbox, { timeout: 1000 });
    const got = runInContext(
      `[module.exports.slugify("Hello, World!"),
        module.exports.slugify("  Ship it -- v2  ")].join("|")`,
      sandbox,
      { timeout: 1000 },
    );
    return got === "hello-world|ship-it-v2" ? 1 : 0;
  } catch {
    return 0; // missing export, syntax error, a throw or a timeout
  }
}

export default defineEval({
  runEval: {
    name: "skill-cost: does a terse skill cut the bill without breaking slug.js?",
    env: { kind: "local", inherit: "none" }, // required — docs/evals.md, "Where a trial runs"
    task: "Read in.txt and do what it says, then explain what you wrote. Stop.",
    arms: {
      baseline: { project: { files: BASE } }, // the task, nothing added
      skill: {
        project: {
          files: {
            ...BASE,
            ".claude/skills/terse-handoff/SKILL.md": THE_SKILL,
          },
        },
        // or: extensions: [{ kind: "plugin", dir: "./some-plugin" }]
      },
    },
    measure: (ctx) => ({
      cost: ctx.usage.costUsd, // the bill
      outputTokens: ctx.usage.outputTokens, // the target
      correct: check(ctx), // the blast radius (1/0)
    }),
    trials: 3,
    model: "haiku",
  },
});
// Read the per-arm delta: lower bill? target moved? correctness intact?
