// .cjs, not .ts: started as `node target-server.cjs` inside a plain node container, with no
// loader and no package around it.
/**
 * The allowed host of scenario 4f (#1062, plan §7): HTTPS on 443 with a certificate signed
 * by the scenario's own CA (/certs), answering ALLOWED_OK. A client trusts it only when a
 * CA-path variable names that CA.
 */
const https = require("node:https");
const { readFileSync } = require("node:fs");

https
  .createServer(
    {
      key: readFileSync("/certs/server.key"),
      cert: readFileSync("/certs/server.pem"),
    },
    (_req, res) => res.end("ALLOWED_OK\n"),
  )
  .listen(443, "0.0.0.0", () => console.log("target-server: listening"));
