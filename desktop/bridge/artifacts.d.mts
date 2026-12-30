export function sanitizeArtifacts(list: unknown): Array<{
  id: string, title: string, relPath: string, projectId?: string, kind: string, createdAt: number, updatedAt: number
}>
