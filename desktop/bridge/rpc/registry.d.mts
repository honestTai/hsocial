type Handler<P, C, R> = (params: P, context: C, target: 'desktop' | 'daemon', remote: boolean) => R
type Method<P, C, R> = {
  targets: ('desktop' | 'daemon')[]
  exposure: 'paired' | 'local'
  effect: 'read' | 'write'
  handler: Handler<P, C, R>
}
export function paired<P, C, R>(effect: 'read' | 'write', handler: Handler<P, C, R>): Method<P, C, R>
export const desktop: typeof paired
export function createRpcRegistry(options?: {target?: 'desktop' | 'daemon', modules?: object[], context?: object}): {
  register(plugin: object): void
  has(name: string): boolean
  dispatch(name: string, params?: object, options?: { remote?: boolean }): Promise<unknown>
}
