type Spec = { grant: string, write?: boolean }
export function manageSpec(method: string): Spec | null
export function runManage(spec: Spec, method: string, params: object,
  dispatch: (method: string, params: object) => Promise<unknown>,
  context: { grant: string, deviceId: string, peerHostId: string, check: () => void }): Promise<unknown>
