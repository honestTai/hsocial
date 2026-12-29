import { desktop, paired } from './registry.mjs'

export const dashboardRpc = {
  id: 'dashboard',
  methods: {
    'dashboard.snapshot': paired('read', (_, { store }, target) => {
      const snapshot = store.getSnapshot()
      return target === 'desktop' ? { ...snapshot, hotCapablePlatforms: [] } : snapshot
    }),
    'dashboard.dataset': paired('read', (params, { store }) => ({ dataset: store.getDataset(String(params.id || '')) })),
    'dashboard.deleteDataset': desktop('write', (params, { store }) => ({ ok: store.deleteDataset(String(params.id || '')) })),
    'dashboard.clearOperations': desktop('write', (_, { store }) => {
      store.clearOperations()
      return { ok: true }
    }),
  },
}
