import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'

// macOS can expose TMPDIR through /var or /tmp symlinks. Resolve only the
// system temp parent, before creating a fresh home. Never resolve user paths.
export function physicalTmpdir() {
  return realpathSync(tmpdir())
}
