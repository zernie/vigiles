// Scratch probe (.mjs: run directly by node, never committed): a logging HTTP proxy and a mock origin.
process.on("uncaughtException", (e) => console.log("ERR", e.code));
import http from "node:http";
const log = (...a) => console.log(new Date().toISOString().slice(17, 23), ...a);
const mock = http.createServer((q, s) => { log("MOCK", q.method, q.url); s.writeHead(500); s.end("{}"); });
const proxy = http.createServer((q, s) => { log("PROXY", q.method, q.url); s.writeHead(502); s.end(); });
proxy.on("connect", (q, sock) => { sock.on("error", () => {}); log("PROXY CONNECT", q.url); sock.end("HTTP/1.1 403 Forbidden\r\n\r\n"); });
mock.listen(47011, "127.0.0.1"); proxy.listen(47012, "127.0.0.1");
setTimeout(() => process.exit(0), 200000);
