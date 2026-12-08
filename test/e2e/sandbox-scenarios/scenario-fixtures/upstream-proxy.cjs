// .cjs, not .ts: started as `node upstream-proxy.cjs` inside a plain node container, with no
// loader and no package around it.
/**
 * The corporate proxy of scenario 4f (#1062, plan §7): the ONLY route from the client's
 * network to the target's. It tunnels CONNECT for clients that send the expected
 * `Proxy-Authorization` and answers 407 otherwise, and logs each tunnel it opens, so the
 * driver can see the chain was taken. Credentials: VIG_PROXY_USER / VIG_PROXY_SECRET.
 */
const http = require("node:http");
const net = require("node:net");

const expected =
  "Basic " +
  Buffer.from(
    `${process.env.VIG_PROXY_USER}:${process.env.VIG_PROXY_SECRET}`,
  ).toString("base64");

const server = http.createServer((_req, res) => {
  res.writeHead(405);
  res.end("CONNECT only\n");
});
server.on("connect", (req, client, head) => {
  if (req.headers["proxy-authorization"] !== expected) {
    console.log(`DENIED-AUTH ${req.url}`);
    client.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
    return;
  }
  const [host, port] = String(req.url).split(":");
  const upstream = net.connect(Number(port), host, () => {
    console.log(`CONNECT ${req.url}`);
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  upstream.on("error", () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"));
  client.on("error", () => upstream.destroy());
});
server.listen(3128, "0.0.0.0", () => console.log("upstream-proxy: listening"));
