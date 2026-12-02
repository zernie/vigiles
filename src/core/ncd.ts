/**
 * Normalized Compression Distance (NCD) — the model-free similarity engine.
 *
 * Extracted from proofs.ts as a NODE-FREE leaf: it depends only on pako's `gzip`
 * (pure JavaScript) and `TextEncoder` (a Web/Node global),
 * so the description-overlap detector can reach it WITHOUT dragging proofs.ts's
 * `node:crypto` (hash.js) import into the in-browser audit bundle. proofs.ts
 * re-exports `ncd` for its existing consumers; the detector imports it from here.
 *
 * `TextEncoder` (not `Buffer.from`) keeps the byte input identical across Node and
 * the browser and removes the node-only `Buffer` global — utf-8 bytes are the same
 * either way, so gzip sees identical input and the compressed length matches.
 *
 * pako, not `node:zlib`, in Node too: a compressed length is a property of the
 * compressor's code, not of the input. Node bundles Chromium's zlib, which has
 * CPU-specific deflate paths: the same two descriptions scored 0.86 on Linux x64
 * and 0.85 in a full test run on a macOS arm64 runner, and pako (the browser's
 * compressor) gave a third set of lengths. One pure-JavaScript compressor makes every score the same on
 * every machine and in the browser.
 */
import { gzip } from "pako";

const utf8 = new TextEncoder();

/**
 * Compressed size of a string via gzip — approximates Kolmogorov complexity
 * (the length of the shortest program that produces the string).
 */
function compressedSize(s: string): number {
  return gzip(utf8.encode(s), { level: 9 }).length;
}

/**
 * Normalized Compression Distance — information-theoretic similarity.
 *
 *   NCD(x, y) = (C(xy) - min(C(x), C(y))) / max(C(x), C(y))
 *
 * Range: [0, 1+ε] where 0 = identical information content.
 * Deterministic. No model dependency. Approximates the universal distance metric.
 *
 * Reference: Li, Chen, Li, Ma, Vitányi (2004) "The Similarity Metric"
 */
export function ncd(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0 && b.length === 0) return 0;

  const ca = compressedSize(a);
  const cb = compressedSize(b);
  const cab = compressedSize(a + b);

  const minC = Math.min(ca, cb);
  const maxC = Math.max(ca, cb);

  if (maxC === 0) return 0;
  return (cab - minC) / maxC;
}
