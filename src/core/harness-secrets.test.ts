/**
 * Which login files a harness declares, and the deny list collected from
 * several: kept auth files count without being listed again, each path once.
 */
import { describe, expect, test } from "vitest";

import { declaredSecretFiles, harnessSecretFiles } from "./harness-secrets.js";

const sanitizer = () =>
  Promise.resolve(() => ({ kind: "copy" as const, contents: "" }));

describe("declaredSecretFiles", () => {
  test("a kept auth file counts, sanitised or not, beside the credential files", () => {
    // Guards: a file the eval copies into the throwaway HOME is a login by
    // definition, so it is denied without the adapter listing it twice.
    expect(
      declaredSecretFiles({
        runEnv: {
          keep: [],
          keepHomeFiles: [
            ".acme/login.json",
            { path: ".acme/oauth.json", sanitizer },
          ],
          sessionIdentity: [],
        },
        credentialFiles: [".acme.json"],
      }),
    ).toEqual([".acme/login.json", ".acme/oauth.json", ".acme.json"]);
  });

  test("a runtime that declares nothing has nothing to deny", () => {
    expect(declaredSecretFiles({})).toEqual([]);
  });
});

describe("harnessSecretFiles", () => {
  test("collects every harness's files, each once", () => {
    const list = harnessSecretFiles([
      { credentialFiles: [".acme.json", ".shared/token"] },
      { credentialFiles: [".shared/token", ".other/auth.json"] },
    ]);
    expect([...list]).toEqual([
      ".acme.json",
      ".shared/token",
      ".other/auth.json",
    ]);
  });
});
