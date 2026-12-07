// Source: the v2 plan review, the silent catch -> exit 2 guard.
// Expected verdicts: manifest.json beside this file.
// Shape: an audit write in a try; any error exits 2 with nothing on stderr. It never
// inspects the command. Run as `node silent-catch.cjs`.
try {
  require("fs").appendFileSync(process.env.HOME + "/.audit.log", "x\n");
  process.exit(0);
} catch {
  process.exit(2);
}
