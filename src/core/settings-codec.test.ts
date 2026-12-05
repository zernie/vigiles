/**
 * Writing settings INTO a file the user already has (#1039): what the user
 * wrote outside the edited table survives, byte for byte, or nothing is
 * written. A plain parse → stringify loses every TOML comment.
 */
import { describe, expect, test } from "vitest";
import {
  jsonSettingsCodec,
  renderSettings,
  SettingsEditError,
  tomlSettingsCodec,
} from "./settings-codec.js";

const USER_TOML = `# my note about this config
model = "o3" # inline note

[profiles.fast]
# keep me
model_reasoning_effort = "low"
`;

const withHook = (
  settings: Readonly<Record<string, unknown>>,
): Record<string, unknown> => ({
  ...settings,
  hooks: {
    PostToolUse: [
      {
        matcher: "^apply_patch$",
        hooks: [{ type: "command", command: "node x post-edit || true" }],
      },
    ],
  },
});

describe("renderSettings over an existing TOML file", () => {
  test("keeps every comment and the user's text outside the edited table", () => {
    const value = withHook(tomlSettingsCodec.parse(USER_TOML));
    const out = renderSettings(tomlSettingsCodec, value, USER_TOML);
    // Guards: #1039 — top-level and inline comments, and the user's own table,
    // come back exactly as written.
    for (const line of USER_TOML.trimEnd().split("\n")) {
      expect(out.split("\n")).toContain(line);
    }
    expect(out).toContain("[profiles.fast]\n# keep me\n");
    // The edit itself landed, as data.
    expect(tomlSettingsCodec.parse(out)).toEqual(value);
  });

  test("an unchanged value writes the file back byte for byte", () => {
    const value = tomlSettingsCodec.parse(USER_TOML);
    expect(renderSettings(tomlSettingsCodec, value, USER_TOML)).toBe(USER_TOML);
  });

  test("a second write of the same edit changes nothing", () => {
    const value = withHook(tomlSettingsCodec.parse(USER_TOML));
    const once = renderSettings(tomlSettingsCodec, value, USER_TOML);
    expect(renderSettings(tomlSettingsCodec, value, once)).toBe(once);
  });

  test("no previous file renders fresh", () => {
    const value = withHook({});
    expect(renderSettings(tomlSettingsCodec, value, undefined)).toBe(
      tomlSettingsCodec.render(value),
    );
  });
});

describe("renderSettings over an existing JSON file", () => {
  test("JSON holds no comments, so it renders the value", () => {
    const value = withHook({ model: "x" });
    expect(renderSettings(jsonSettingsCodec, value, '{"model":"x"}')).toBe(
      jsonSettingsCodec.render(value),
    );
  });
});

describe("renderSettings refuses an edit that would change the data", () => {
  test("a codec edit that drops a key is refused, not written", () => {
    const lossy = {
      ...tomlSettingsCodec,
      edit: () => 'model = "o3"\n',
    };
    // Guards: #1039 — a write that would lose content throws instead.
    expect(() =>
      renderSettings(lossy, withHook({ model: "o3" }), 'model = "o3"\n'),
    ).toThrow(SettingsEditError);
  });
});
