#!/usr/bin/env node
/**
 * Generate Microsoft Store MSIX VisualElements PNG assets from desktop/src-tauri/icons/icon.png.
 *
 * Outputs under desktop/src-tauri/installer/msix/Assets/:
 *   - StoreLogo.png                      (50x50)
 *   - Square44x44Logo.png                (44x44)
 *   - Square44x44Logo.scale-200.png      (88x88)
 *   - Square71x71Logo.png                (71x71)
 *   - Square71x71Logo.scale-200.png      (142x142)
 *   - Square150x150Logo.png              (150x150)
 *   - Square150x150Logo.scale-200.png    (300x300)
 *   - Wide310x150Logo.png                (310x150, centered icon on transparent canvas)
 *   - Wide310x150Logo.scale-200.png      (620x300, centered icon on transparent canvas)
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const TAURI_DIR = path.join(DESKTOP_DIR, 'src-tauri')
const ICON_PATH = path.join(TAURI_DIR, 'icons', 'icon.png')
const OUT_DIR = path.join(TAURI_DIR, 'installer', 'msix', 'Assets')

export const MSIX_ASSET_SPECS = [
  { name: 'StoreLogo.png', width: 50, height: 50, paddingRatio: 0.06 },
  { name: 'Square44x44Logo.png', width: 44, height: 44, paddingRatio: 0.04 },
  { name: 'Square44x44Logo.scale-200.png', width: 88, height: 88, paddingRatio: 0.04 },
  { name: 'Square71x71Logo.png', width: 71, height: 71, paddingRatio: 0.1 },
  { name: 'Square71x71Logo.scale-200.png', width: 142, height: 142, paddingRatio: 0.1 },
  { name: 'Square150x150Logo.png', width: 150, height: 150, paddingRatio: 0.16 },
  { name: 'Square150x150Logo.scale-200.png', width: 300, height: 300, paddingRatio: 0.16 },
  { name: 'Wide310x150Logo.png', width: 310, height: 150, paddingRatio: 0.18 },
  { name: 'Wide310x150Logo.scale-200.png', width: 620, height: 300, paddingRatio: 0.18 },
]

export async function generateMsixAssets({ iconPath = ICON_PATH, outDir = OUT_DIR } = {}) {
  if (!fs.existsSync(iconPath)) {
    throw new Error(`Missing source icon: ${iconPath}`)
  }
  fs.mkdirSync(outDir, { recursive: true })
  const img = await loadImage(iconPath)
  const written = []

  for (const spec of MSIX_ASSET_SPECS) {
    const canvas = createCanvas(spec.width, spec.height)
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, spec.width, spec.height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'

    const shortSide = Math.min(spec.width, spec.height)
    const drawSize = Math.round(shortSide * (1 - spec.paddingRatio * 2))
    const dx = Math.round((spec.width - drawSize) / 2)
    const dy = Math.round((spec.height - drawSize) / 2)
    ctx.drawImage(img, dx, dy, drawSize, drawSize)

    const target = path.join(outDir, spec.name)
    fs.writeFileSync(target, canvas.toBuffer('image/png'))
    written.push({ name: spec.name, width: spec.width, height: spec.height, path: target })
  }

  return written
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await generateMsixAssets()
  console.log(`[gen-msix-assets] Generated ${results.length} MSIX VisualElements PNGs in ${OUT_DIR}`)
}
