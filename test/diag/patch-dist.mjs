// Throwaway: print the confined request and the agent's full output for each confined harness run.
import { readFileSync, writeFileSync } from "node:fs";
const f = "dist/harness-test.js";
const s = readFileSync(f, "utf8");
const from = "const res = await confiner.run(confinedRequest(run, mock.url));";
if (!s.includes(from)) throw new Error("patch anchor not found");
writeFileSync(f, s.replace(from, `const __req = confinedRequest(run, mock.url);
        const res = await confiner.run(__req);
        console.error("DIAG req", JSON.stringify({ command: __req.command, env: __req.env, network: __req.network, timeoutMs: __req.timeoutMs, cwd: __req.cwd, home: __req.home }));
        console.error("DIAG res", JSON.stringify({ ...res, stdout: String(res.stdout ?? "").slice(-5000), stderr: String(res.stderr ?? "").slice(-5000) }));
        console.error("DIAG mock requests", mock.requests.length);`));
