/**
 * Vitest global setup: every test run gets a throwaway temp dir and HOME.
 *
 * TMPDIR, TMP, TEMP and HOME point at a fresh directory created under the
 * REAL temp dir (captured before the override), and the directory is removed
 * at teardown. A hook a test runs that escapes its sandbox, or a test that
 * runs one unconfined on purpose, then deletes or writes only inside this
 * throwaway root, never the machine's own temp dir or home.
 *
 * Tools that find their install through HOME keep finding it: RUSTUP_HOME and
 * CARGO_HOME, which rustup derives from HOME, are pinned to the real home
 * unless the caller set them, so `cargo clippy` still runs.
 *
 * The real home stays reachable as `VIGILES_REAL_HOME`, for the few tests
 * that genuinely read it (a logged-in agent CLI's credentials). The real temp
 * dir is `VIGILES_REAL_TMPDIR`. The root itself is `VIGILES_TEST_ROOT`, so a
 * test can prove the override is in place.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** Point the temp dir and HOME at a fresh throwaway root; return its teardown. */
export default function setup(): () => void {
  const realTmp = tmpdir();
  const realHome = homedir();
  const root = mkdtempSync(join(realTmp, "vigiles-test-run-"));
  const tmp = join(root, "tmp");
  const home = join(root, "home");
  mkdirSync(tmp);
  mkdirSync(home);
  Object.assign(process.env, {
    RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(realHome, ".rustup"),
    CARGO_HOME: process.env.CARGO_HOME ?? join(realHome, ".cargo"),
    VIGILES_REAL_TMPDIR: realTmp,
    VIGILES_REAL_HOME: realHome,
    VIGILES_TEST_ROOT: root,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    HOME: home,
  });
  return () => {
    rmSync(root, { recursive: true, force: true });
  };
}
