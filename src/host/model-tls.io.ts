/**
 * The TLS the egress proxy answers a `mock-model` run with: a CA made for the
 * one run, and one certificate for the model host signed by it.
 *
 * 🔴 Built in memory, inside the proxy's own process, never on disk, argv or
 * env: the sandbox reads by a deny list, so any file the host writes for the
 * run is readable from inside it, and argv is visible to every process on
 * macOS. Only the CA's PUBLIC certificate is written (the trust bundle). The
 * CA's private key lives in `mintHostTls`'s frame and is dropped once the
 * host's certificate is signed, which is before the proxy reports its port and
 * so before the sandbox starts: nothing the run can reach can sign another
 * certificate it would trust.
 *
 * The certificates come from sandbox-runtime's own TLS-terminating proxy code
 * (`generateCa`, `mintLeafCert`), so there is one certificate minter in the
 * install, pinned with srt itself (an exact version in `package.json`); the
 * handshake test beside this file breaks if a release moves them.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { generateCa } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-ca.js";
import { mintLeafCert } from "@anthropic-ai/sandbox-runtime/dist/sandbox/mitm-leaf.js";
import type { CaBundle } from "../core/confine.js";

/** What a TLS server answering as one host needs, and the CA a client must trust. */
export interface HostTls {
  /** The host's certificate, followed by the CA's (PEM). */
  readonly cert: string;
  /** The host certificate's private key (PEM); held in memory only. */
  readonly key: string;
  /** The CA's certificate (PEM), the one public piece. */
  readonly caCert: string;
}

/** A CA for one run, and `host`'s certificate signed by it; the CA's key does not outlive the call. */
export function mintHostTls(host: string): HostTls {
  const ca = generateCa({
    cn: "vigiles mock model (one run)",
    validityDays: 2,
  });
  const leaf = mintLeafCert(
    {
      ...ca,
      certPath: "",
      keyPath: "",
      trustBundlePath: "",
      leafCerts: new Map(),
      secureContexts: new Map(),
      // Read only by srt's own proxy (a CRL it serves on Windows); a leaf
      // minted here carries no CRL distribution point.
      crlDer: Buffer.alloc(0),
      ephemeral: false,
    },
    host,
  );
  return { cert: leaf.certPem, key: leaf.keyPem, caCert: ca.certPem };
}

/** The bytes of one CA file the run already trusted, or a refusal naming it. */
function included(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch (e) {
    throw new Error(
      `the run already trusts the CA file ${path}, which cannot be read (${String(e)}); point the variable at a readable PEM file or unset it`,
      { cause: e },
    );
  }
}

/**
 * Write the run's trust bundle: the files it already trusted, then `caCert`.
 * A file is copied as it is, never edited in place; one that cannot be read
 * throws, because a bundle without it would silently drop a CA the user set.
 */
export function writeCaBundle(bundle: CaBundle, caCert: string): void {
  const parts = [...bundle.include.map(included), caCert];
  writeFileSync(
    bundle.path,
    parts.map((p) => (p.endsWith("\n") ? p : `${p}\n`)).join(""),
  );
}
