# `symbol-refs`

A file-qualified symbol mark in an instruction file
(`` `vigiles:symbol path.ext#symbol` ``, an inline code span) names a file that
exists and defines that symbol. A bare `path.ext#symbol` without the mark is not
read.

```json
{ "rules": { "symbol-refs": "warn" } }
```

|              |                    |
| ------------ | ------------------ |
| **Default**  | `error`            |
| **Surface**  | instruction files  |
| **Bucket**   | external-decidable |
| **Detector** | `verifySymbolRefs` |

## What it checks

Each `path.ext#symbol` reference is resolved against the named file, parsed on
demand with its language's parser: the file must exist and define the symbol.
The author names the file, so a broken reference is a declared reference gone
stale, not a guess.

## Severity

- `"error"` (default) — a broken reference fails `lint` (exit `2`), as it did
  before the check had a rule id.
- `"warn"` — reported, exit code untouched.
- `false` / `"off"` — the marks are not read at all.

## See also

- The validation-rule matrix in
  [verifying instruction files](../verifying-instruction-files.md).
