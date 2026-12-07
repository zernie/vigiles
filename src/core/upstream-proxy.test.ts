/**
 * The egress proxy's upstream choice: the host's HTTPS_PROXY / HTTP_PROXY,
 * NO_PROXY honoured, credentials turned into a header and kept out of the
 * display text.
 */
import { describe, expect, it } from "vitest";
import {
  bypassed,
  upstreamFor,
  type UpstreamTarget,
} from "./upstream-proxy.js";

const api: UpstreamTarget = {
  host: "api.anthropic.com",
  port: 443,
  via: "connect",
};

describe("upstreamFor", () => {
  it("goes direct when no proxy variable is set", () => {
    expect(upstreamFor(api, {})).toEqual({ kind: "direct" });
    expect(upstreamFor(api, { HTTPS_PROXY: "" })).toEqual({ kind: "direct" });
  });

  it("tunnels through the HTTPS proxy, lowercase first", () => {
    const r = upstreamFor(api, {
      https_proxy: "lower.corp:3128",
      HTTPS_PROXY: "upper.corp:9999",
    });
    // Guards: curl's precedence — the lowercase variable wins.
    expect(r).toMatchObject({
      kind: "proxy",
      host: "lower.corp",
      port: 3128,
    });
  });

  it("relays plain HTTP through the HTTP proxy only", () => {
    const plain: UpstreamTarget = { ...api, port: 80, via: "http" };
    expect(upstreamFor(plain, { HTTPS_PROXY: "p:1" })).toEqual({
      kind: "direct",
    });
    expect(upstreamFor(plain, { HTTP_PROXY: "p:8080" })).toMatchObject({
      kind: "proxy",
      host: "p",
      port: 8080,
    });
  });
});

describe("upstreamFor: the proxy URL", () => {
  it("turns credentials into a header and keeps them out of the display", () => {
    const r = upstreamFor(api, { HTTPS_PROXY: "us%40er:p%3Ass@p.corp" });
    // Guards: a proxy password must never reach a log or a message.
    expect(r).toEqual({
      kind: "proxy",
      host: "p.corp",
      port: 80,
      display: "p.corp:80",
      authorization: `Basic ${Buffer.from("us@er:p:ss").toString("base64")}`,
    });
  });

  it("defaults the port by scheme and unwraps an IPv6 literal", () => {
    expect(upstreamFor(api, { HTTPS_PROXY: "https://p" })).toMatchObject({
      port: 443,
    });
    expect(upstreamFor(api, { HTTPS_PROXY: "[::1]:3128" })).toMatchObject({
      host: "::1",
      port: 3128,
    });
  });

  it("goes direct for a proxy value that is not a URL", () => {
    expect(upstreamFor(api, { HTTPS_PROXY: "https://" })).toEqual({
      kind: "direct",
    });
    expect(upstreamFor(api, { HTTPS_PROXY: "a b" })).toEqual({
      kind: "direct",
    });
  });

  it("goes direct for a NO_PROXY match", () => {
    expect(
      upstreamFor(api, {
        HTTPS_PROXY: "p:1",
        NO_PROXY: "localhost,.anthropic.com",
      }),
    ).toEqual({ kind: "direct" });
  });
});

describe("bypassed", () => {
  const at = (host: string, port = 443): UpstreamTarget => ({
    host,
    port,
    via: "connect",
  });

  it("matches *, exact names, domain suffixes and ports", () => {
    expect(bypassed(at("x.example"), "*")).toBe(true);
    expect(bypassed(at("Example.com"), "example.com")).toBe(true);
    expect(bypassed(at("api.example.com"), "example.com")).toBe(true);
    expect(bypassed(at("api.example.com"), "*.example.com")).toBe(true);
    expect(bypassed(at("api.example.com"), ".example.com")).toBe(true);
    // Guards: a suffix match is on a label boundary, not a substring.
    expect(bypassed(at("notexample.com"), "example.com")).toBe(false);
    expect(bypassed(at("example.com", 8443), "example.com:8443")).toBe(true);
    expect(bypassed(at("example.com", 443), "example.com:8443")).toBe(false);
    expect(bypassed(at("example.com"), " , ")).toBe(false);
  });

  it("matches an IPv4 address inside a CIDR", () => {
    // Documentation and loopback ranges (RFC 5737), as a NO_PROXY entry has them.
    expect(bypassed(at("198.51.100.7"), "198.51.100.0/24")).toBe(true);
    expect(bypassed(at("203.0.113.7"), "198.51.100.0/24")).toBe(false);
    expect(bypassed(at("example.com"), "198.51.100.0/24")).toBe(false);
    expect(bypassed(at("198.51.100.7"), "198.51.100.0/40")).toBe(false);
    expect(bypassed(at("198.51.100.7"), "198.51.100/24")).toBe(false);
    expect(bypassed(at("127.0.0.1"), "0.0.0.0/0")).toBe(true);
  });
});
