import { defineProvider } from "vigiles/hook";

export default defineProvider({
  name: "branch",
  run: "git branch --show-current",
});
