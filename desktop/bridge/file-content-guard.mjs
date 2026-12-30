import { publicText } from './secret-guard.mjs'

const config = /\.(?:env|json|ya?ml|toml|ini|conf|pem|key|cfg|properties)$/i
const unreadable = () => new Error('无法安全检查文件内容')

// A UTF-16 BOM is authoritative. For BOM-less text look for runs of ASCII
// code units (including keys), not a single zero in an image or ZIP header.
/** @param {Buffer} bytes */
function encoding(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return 'utf-16le'
  if (bytes[0] === 254 && bytes[1] === 255) return 'utf-16be'
  if (!bytes.includes(0)) return 'utf-8'
  let le = 0, be = 0
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const a = bytes[i], b = bytes[i + 1]
    le = !b && a >= 9 && a < 127 ? le + 1 : 0
    be = !a && b >= 9 && b < 127 ? be + 1 : 0
    if (le >= 3) return 'utf-16le'
    if (be >= 3) return 'utf-16be'
  }
  return 'utf-8'
}

// Feed the same bytes used for the payload or digest. Streaming decoding keeps
// split code points intact and never changes the downloaded file's hash.
/** @param {string} name @returns {(bytes:Buffer, final?:boolean)=>string} */
export function contentGuard(name) {
  const strict = config.test(name)
  /** @type {TextDecoder|undefined} */
  let decoder
  let tail = ''
  return (bytes, final = false) => {
    const codec = decoder?.encoding ?? encoding(bytes)
    decoder ??= new TextDecoder(codec, { fatal: strict })
    let text
    try { text = decoder.decode(bytes, { stream: !final }) } catch { throw unreadable() }
    if (strict && /[\x00-\x08\x0b\x0e-\x1f\x7f\ufffd]/.test(text)) throw unreadable()
    const scan = tail + text
    publicText(scan)
    // A BOM-less document can begin with a full chunk of non-ASCII text.
    // A late interleaved key must still be recognized across the split.
    if (scan.includes('\0')) publicText(scan.replaceAll('\0', ''))
    tail = scan.slice(-1024)
    return text
  }
}
