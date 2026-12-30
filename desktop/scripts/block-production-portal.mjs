// Preload before bridge fixtures. A missed mock must never fall through to production,
// even when the caller catches network errors or the test runner loses its environment.
const fetchLocal = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname === 'hsocial.app') {
    process.stderr.write('Unexpected production portal request in bridge test\n')
    process.exit(95)
  }
  return fetchLocal(input, init)
}
