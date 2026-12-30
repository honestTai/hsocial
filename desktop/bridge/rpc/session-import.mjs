// @ts-check
import { desktop } from './registry.mjs'

/** @typedef {{sessionImporter:import('../session-importer.mjs').SessionImporter}} Context */
export const sessionImportRpc = {
  id: 'session-import',
  methods: {
    'sessions.scanExternal': desktop('read',
      /** @param {{sources?:string[]}} p @param {Context} ctx */
      (p, { sessionImporter }) => sessionImporter.scanExternal(p)),
    'sessions.importExternal': desktop('write',
      /** @param {{externalIds:string[]}} p @param {Context} ctx */
      (p, { sessionImporter }) => sessionImporter.importExternal(p)),
  },
}
