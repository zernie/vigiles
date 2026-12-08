/**
 * Process entry of the host-side egress proxy: `node dist/egress-proxy.js
 * <log-ndjson> <port-file> <plan-json>`. Records every CONNECT / absolute-URI
 * request and refuses (403) what is not on the allow list; the logic is in
 * `src/host/egress-proxy-server.io.ts`, the spawner in `src/host/egress-proxy.io.ts`.
 */
/* v8 ignore start -- a process entry, exercised through the io tests. */
import { runEgressProxy } from "./host/egress-proxy-server.io.js";

await runEgressProxy(process.argv.slice(2));
/* v8 ignore stop */
