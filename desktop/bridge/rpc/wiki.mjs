// @ts-check
import { desktop, paired } from './registry.mjs'

/** @typedef {import('../wiki-store.mjs').WikiStore} WikiStore */
/** @template P,R @param {(store:WikiStore,p:P)=>R} fn */
function call(fn) {
  /** @param {P} p @param {{wikiStore:WikiStore}} ctx */
  return (p, { wikiStore }) => fn(wikiStore, p)
}

export const wikiRpc = {
  id: 'wiki',
  methods: {
    'wiki.listVaults': paired('read', call(s => s.listVaults())),
    'wiki.mountVault': desktop('write', call((s, p) => s.mountVault(p))),
    'wiki.unmountVault': desktop('write', call((s, p) => s.unmountVault(p))),
    'wiki.listPages': paired('read', call((s, p) => s.listPages(p))),
    'wiki.readPage': paired('read', call((s, p) => s.readPage(p))),
    'wiki.savePage': paired('write', call(
      /** @param {WikiStore} s @param {Parameters<WikiStore['savePage']>[0]} p */
      (s, p) => s.savePage(p),
    )),
    'wiki.deletePage': paired('write', call(
      /** @param {WikiStore} s @param {Parameters<WikiStore['deletePage']>[0]} p */
      (s, p) => s.deletePage(p),
    )),
    'wiki.search': paired('read', call((s, p) => s.search(p))),
    'wiki.graph': paired('read', call((s, p) => s.graph(p))),
    'wiki.readRaw': paired('read', call((s, p) => s.readRaw(p))),
    'wiki.listRaw': paired('read', call((s, p) => s.listRaw(p))),
    'wiki.ingestRaw': paired('write', call((s, p) => s.ingestRaw(p))),
  },
}
