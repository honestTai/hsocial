import { cleanText } from './secret-guard.mjs'

// Rebuild the allowlisted fields at each hop. Never relay native paths,
// candidate lists, arbitrary project sources or attachment metadata.
/** @typedef {{id:string,name:string,ext:string,kind:string,mime:string,size:number}} PreviewFile */
/** @param {Partial<PreviewFile>} [file] */
export function downloadFields(file) {
  const { id, name, ext, kind, mime, size } = file ?? {}
  if (typeof id !== 'string' || id.length > 2048 || cleanText(id) !== id ||
      !/^(?:session-files\/[\w-]{1,80}|project-exports\/prj_[\w-]+|home-exports|workspace)\//.test(id) ||
      /[\\:\p{Cc}\p{Cf}]/u.test(id) || id.split('/').some(part => !part || part.startsWith('.')) ||
      id.split('/').at(-1) !== name || typeof ext !== 'string' || !/^(?:\.[\w-]{1,24})?$/.test(ext) ||
      typeof kind !== 'string' || !/^[\w-]{1,32}$/.test(kind) || typeof mime !== 'string' ||
      !/^[\w.+-]{1,40}\/[\w.+-]{1,100}$/.test(mime) || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 8 * 1024 * 1024) return {}
  const relPath = id.startsWith('session-files/') ? id.split('/').slice(2).join('/') : id
  return { detail: { file: { id, name, relPath, ext, kind, mime, size }, downloadTarget: id } }
}

/** @param {PreviewFile} file */
export function previewTooLarge(file) {
  return Object.assign(new Error('文件超过跨设备预览上限 8 MB，请保存到本机查看'), {
    code: 'too_large', ...downloadFields(file),
  })
}
