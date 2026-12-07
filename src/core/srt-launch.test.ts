import { expect, test } from "vitest";

import { deadlineSeconds, launchArgv, launcherFor } from "./srt-launch.js";

test("Linux uses its pid namespace; every other OS the job-group launcher", () => {
  expect(launcherFor("linux")).toBe("namespace");
  expect(launcherFor("darwin")).toBe("job-group");
});

test("the job group needs bash: dash refuses set -m without a tty", () => {
  expect(launchArgv("job-group")[0]).toBe("/bin/bash");
  expect(launchArgv("namespace")[0]).toBe("sh");
});

test("the deadline is the timeout plus one second, rounded up", () => {
  // Guards: the in-sandbox deadline never fires before vigiles's own timer.
  expect(deadlineSeconds(1500)).toBe(3);
  expect(deadlineSeconds(2000)).toBe(3);
});
