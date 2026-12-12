/**
 * Turn a photo of a signature on paper into ink-only PNG with a transparent background.
 * Everything runs locally on a canvas.
 */

export type InkColor = 'black' | 'blue' | 'original'

export interface SourceImage {
  width: number
  height: number
  /** RGBA pixels, downscaled to at most MAX_SIDE on the long side */
  data: Uint8ClampedArray
  /** per-pixel ink darkness relative to the local paper colour, 0 (paper) .. 1 (darkest) */
  ink: Float32Array
}

const MAX_SIDE = 1600
const BLOCK = 24

const INK_RGB: Record<Exclude<InkColor, 'original'>, [number, number, number]> = {
  black: [17, 17, 24],
  blue: [22, 52, 170],
}

export async function loadSource(file: File): Promise<SourceImage> {
  if (!file.type.startsWith('image/')) throw new Error('Pilih file gambar (JPG atau PNG).')
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Gambar tidak bisa dibaca. Coba foto lain (JPG atau PNG).')
  }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height))
  const width = Math.max(1, Math.round(bmp.width * k))
  const height = Math.max(1, Math.round(bmp.height * k))
  const c = new OffscreenCanvas(width, height)
  const ctx = c.getContext('2d')!
  // a transparent PNG (already cut out) would read as black: put it on white first
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bmp, 0, 0, width, height)
  bmp.close()
  const { data } = ctx.getImageData(0, 0, width, height)
  return { width, height, data, ink: inkMap(data, width, height) }
}

/**
 * Darkness relative to the paper around each pixel. The paper level is the bright
 * end (90th percentile) of each block, bilinearly interpolated, so a shadow or uneven
 * light across the sheet doesn't turn into a grey smear.
 */
function inkMap(data: Uint8ClampedArray, w: number, h: number): Float32Array {
  const lum = new Float32Array(w * h)
  for (let i = 0, p = 0; p < lum.length; i += 4, p++) {
    lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
  }

  const bw = Math.ceil(w / BLOCK)
  const bh = Math.ceil(h / BLOCK)
  const paper = new Float32Array(bw * bh)
  const hist = new Uint32Array(256)
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      hist.fill(0)
      let n = 0
      for (let y = by * BLOCK; y < Math.min(h, (by + 1) * BLOCK); y++) {
        for (let x = bx * BLOCK; x < Math.min(w, (bx + 1) * BLOCK); x++) {
          hist[lum[y * w + x] | 0]++
          n++
        }
      }
      let target = n * 0.1
      let v = 255
      while (v > 0 && (target -= hist[v]) > 0) v--
      paper[by * bw + bx] = Math.max(v, 40)
    }
  }

  const ink = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / BLOCK - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(bh - 1, y0 + 1)
    const ty = fy - y0
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / BLOCK - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(bw - 1, x0 + 1)
      const tx = fx - x0
      const bg =
        (paper[y0 * bw + x0] * (1 - tx) + paper[y0 * bw + x1] * tx) * (1 - ty) +
        (paper[y1 * bw + x0] * (1 - tx) + paper[y1 * bw + x1] * tx) * ty
      ink[y * w + x] = Math.max(0, 1 - lum[y * w + x] / bg)
    }
  }
  return ink
}

export interface ExtractOptions {
  /** 0..1: higher keeps fainter strokes */
  sensitivity: number
  color: InkColor
}

/** Ink-only PNG (data URL), cropped to the strokes. Null when nothing was found. */
export function extractSignature(src: SourceImage, { sensitivity, color }: ExtractOptions) {
  const { width: w, height: h, data, ink } = src
  // cut-off in darkness: 0.32 (only solid strokes) .. 0.06 (faint pencil)
  const lo = 0.32 - sensitivity * 0.26
  const hi = lo + 0.22

  const alpha = new Uint8ClampedArray(w * h)
  const rowInk = new Uint32Array(h)
  const colInk = new Uint32Array(w)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      const t = Math.min(1, Math.max(0, (ink[p] - lo) / (hi - lo)))
      const a = t * t * (3 - 2 * t) // smoothstep: soft, anti-aliased edges
      alpha[p] = a * 255
      if (a > 0.5) {
        rowInk[y]++
        colInk[x]++
      }
    }
  }

  // crop to rows/columns that carry real strokes, ignoring stray specks
  const minRow = Math.max(2, Math.round(w * 0.002))
  const minCol = Math.max(2, Math.round(h * 0.002))
  let top = 0
  while (top < h && rowInk[top] < minRow) top++
  let bottom = h - 1
  while (bottom > top && rowInk[bottom] < minRow) bottom--
  let left = 0
  while (left < w && colInk[left] < minCol) left++
  let right = w - 1
  while (right > left && colInk[right] < minCol) right--
  if (top >= bottom || left >= right) return null

  const pad = Math.round(Math.max(right - left, bottom - top) * 0.03) + 2
  top = Math.max(0, top - pad)
  left = Math.max(0, left - pad)
  bottom = Math.min(h - 1, bottom + pad)
  right = Math.min(w - 1, right + pad)
  const cw = right - left + 1
  const ch = bottom - top + 1

  const out = new ImageData(cw, ch)
  const fixed = color === 'original' ? null : INK_RGB[color]
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const p = (y + top) * w + (x + left)
      const o = (y * cw + x) * 4
      if (fixed) {
        out.data[o] = fixed[0]
        out.data[o + 1] = fixed[1]
        out.data[o + 2] = fixed[2]
      } else {
        // the pen's own colour, deepened so it doesn't look washed out once the paper is gone
        out.data[o] = data[p * 4] * 0.7
        out.data[o + 1] = data[p * 4 + 1] * 0.7
        out.data[o + 2] = data[p * 4 + 2] * 0.7
      }
      out.data[o + 3] = alpha[p]
    }
  }

  const c = document.createElement('canvas')
  c.width = cw
  c.height = ch
  c.getContext('2d')!.putImageData(out, 0, 0)
  return { url: c.toDataURL('image/png'), width: cw, height: ch }
}

/* ---------- signatures (in memory only) ---------- */

export interface Signature {
  id: string
  url: string
  /** width / height */
  ratio: number
}

const MAX_SAVED = 4

/** Signatures live in memory only. Remove anything stored by older versions. */
export function clearLegacyStorage() {
  try {
    localStorage.removeItem('pdfstudio.signatures')
  } catch {
    /* storage blocked: nothing to clear */
  }
}

export function limitSaved(list: Signature[]): Signature[] {
  return list.slice(0, MAX_SAVED)
}
