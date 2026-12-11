import { experimental_defineHook, deny, allow } from "vigiles/hook";

export default experimental_defineHook({
  on: "PreToolUse",
  decide: (e) =>
    e.command.runs("git push", { force: true })
      ? deny("no force-push")
      : allow(),
});
