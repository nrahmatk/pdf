import { PDFDocument, PDFFont, PDFPage, StandardFonts, degrees, rgb } from 'pdf-lib'

export type PaperSize = 'original' | 'A4' | 'F4' | 'Letter' | 'Legal' | 'A3' | 'A5'
export type Orientation = 'original' | 'portrait' | 'landscape'
export interface PageOptions {
  size: PaperSize
  orientation: Orientation
}

// points (1/72 inch), portrait
const SIZES: Record<Exclude<PaperSize, 'original'>, [number, number]> = {
  A3: [841.89, 1190.55],
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  F4: [609.45, 935.43], // 215 x 330 mm
  Letter: [612, 792],
  Legal: [612, 1008],
}

export const PAPER_SIZES: PaperSize[] = ['original', 'A4', 'F4', 'Letter', 'Legal', 'A3', 'A5']

export async function loadPdf(bytes: ArrayBuffer): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { updateMetadata: false })
}

/** Normalised rotation of a page: 0, 90, 180, 270. */
function rotationOf(page: PDFPage): number {
  return (((page.getRotation().angle % 360) + 360) % 360)
}

/** Visible size of a page (CropBox, taking /Rotate into account). */
function visibleSize(page: PDFPage): [number, number] {
  const { width, height } = page.getCropBox()
  const r = rotationOf(page)
  return r === 90 || r === 270 ? [height, width] : [width, height]
}

/**
 * Append the given pages of `src` to `out`.
 * - Original size: pages are copied byte-for-byte (only /Rotate may change for orientation).
 * - Other sizes: the original page is embedded as a vector Form XObject and
 *   scaled to fit, centred. No rasterising, so quality is unchanged.
 */
export async function appendPages(
  out: PDFDocument,
  src: PDFDocument,
  indices: number[],
  opts: PageOptions,
) {
  if (opts.size === 'original') {
    const copied = await out.copyPages(src, indices)
    for (const page of copied) {
      if (opts.orientation !== 'original') {
        const [w, h] = visibleSize(page)
        const isLandscape = w > h
        if ((opts.orientation === 'landscape') !== isLandscape && w !== h) {
          page.setRotation(degrees((rotationOf(page) + 90) % 360))
        }
      }
      out.addPage(page)
    }
    return
  }

  for (const i of indices) {
    const srcPage = src.getPage(i)
    const crop = srcPage.getCropBox()
    const embedded = await out.embedPage(srcPage, {
      left: crop.x,
      bottom: crop.y,
      right: crop.x + crop.width,
      top: crop.y + crop.height,
    })
    const rot = rotationOf(srcPage)
    const [vw, vh] = visibleSize(srcPage)

    let [tw, th] = SIZES[opts.size]
    const wantLandscape =
      opts.orientation === 'landscape' || (opts.orientation === 'original' && vw > vh)
    if (wantLandscape) [tw, th] = [th, tw]

    const s = Math.min(tw / vw, th / vh)
    const ox = (tw - vw * s) / 2
    const oy = (th - vh * s) / 2
    const w = crop.width * s
    const h = crop.height * s

    const page = out.addPage([tw, th])
    // /Rotate is clockwise; drawPage rotation is counter-clockwise around the draw origin.
    if (rot === 0) page.drawPage(embedded, { x: ox, y: oy, width: w, height: h })
    else if (rot === 90)
      page.drawPage(embedded, { x: ox, y: oy + w, width: w, height: h, rotate: degrees(-90) })
    else if (rot === 180)
      page.drawPage(embedded, { x: ox + w, y: oy + h, width: w, height: h, rotate: degrees(180) })
    else page.drawPage(embedded, { x: ox + h, y: oy, width: w, height: h, rotate: degrees(90) })
  }
}

export async function mergePdfs(files: ArrayBuffer[], opts: PageOptions): Promise<Uint8Array> {
  const out = await PDFDocument.create()
  for (const bytes of files) {
    const src = await loadPdf(bytes)
    await appendPages(out, src, src.getPageIndices(), opts)
  }
  return out.save()
}

export async function extractPages(
  bytes: ArrayBuffer,
  indices: number[],
  opts: PageOptions,
): Promise<Uint8Array> {
  const src = await loadPdf(bytes)
  const out = await PDFDocument.create()
  await appendPages(out, src, indices, opts)
  return out.save()
}

/* ---------- text editing ---------- */

export type FontFamily = 'sans' | 'serif' | 'mono'
export type RGB = [number, number, number] // 0-255

/** One replaced piece of text. All geometry is in PDF user space (points). */
export interface TextEdit {
  page: number
  /** baseline origin of the original text */
  x: number
  y: number
  /** text direction in degrees, counter-clockwise */
  angle: number
  size: number
  /** width of the original text */
  width: number
  /** top / bottom of the glyph box relative to the baseline, in multiples of size */
  ascent: number
  descent: number
  text: string
  family: FontFamily
  bold: boolean
  italic: boolean
  color: RGB
  background: RGB
}

const STANDARD: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // regular, bold, italic, bold italic
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
}

/** Drop characters the standard (WinAnsi) fonts cannot encode, instead of failing the save. */
function encodable(font: PDFFont, text: string): string {
  const set = new Set(font.getCharacterSet())
  return [...text].filter((ch) => set.has(ch.codePointAt(0)!)).join('')
}

/**
 * Replace pieces of text in place. Only the edited spots change: each is covered with
 * a rectangle in the sampled background colour and the new text is drawn on top.
 * Every other object of the document (fonts, images, layout) is kept as is.
 */
export async function applyTextEdits(bytes: ArrayBuffer, edits: TextEdit[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const fonts = new Map<StandardFonts, PDFFont>()
  const fontFor = async (e: TextEdit) => {
    const name = STANDARD[e.family][(e.bold ? 1 : 0) + (e.italic ? 2 : 0)]
    if (!fonts.has(name)) fonts.set(name, await doc.embedFont(name))
    return fonts.get(name)!
  }

  for (const e of edits) {
    const page = doc.getPage(e.page)
    const font = await fontFor(e)
    const text = encodable(font, e.text)
    const newWidth = text ? font.widthOfTextAtSize(text, e.size) : 0

    const rad = (e.angle * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    // local point (lx, ly) relative to the baseline origin -> page space
    const at = (lx: number, ly: number) => ({ x: e.x + lx * cos - ly * sin, y: e.y + lx * sin + ly * cos })

    const pad = e.size * 0.06
    const bottom = e.descent * e.size - pad
    const corner = at(-pad, bottom)
    const c = (v: RGB) => rgb(v[0] / 255, v[1] / 255, v[2] / 255)

    page.drawRectangle({
      ...corner,
      width: Math.max(e.width, newWidth) + pad * 2,
      height: (e.ascent - e.descent) * e.size + pad * 2,
      rotate: degrees(e.angle),
      color: c(e.background),
      borderWidth: 0,
    })
    if (text) {
      page.drawText(text, { x: e.x, y: e.y, size: e.size, font, color: c(e.color), rotate: degrees(e.angle) })
    }
  }
  return doc.save()
}

/** A signature placed on a page. Box is a fraction of the page as seen on screen (top-left origin). */
export interface Placement {
  id: string
  page: number
  /** PNG data URL */
  url: string
  x: number
  y: number
  w: number
  h: number
}

/**
 * Stamp signature images onto their pages. Nothing else in the document changes.
 * The on-screen box is mapped back through the page's CropBox and /Rotate, and the image
 * is rotated with the page so it shows upright exactly where it was placed.
 */
export async function applySignatures(bytes: ArrayBuffer, placements: Placement[]): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const images = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>()
  for (const p of placements) {
    if (!images.has(p.url)) images.set(p.url, await doc.embedPng(p.url))
    const page = doc.getPage(p.page)
    const crop = page.getCropBox()
    const r = rotationOf(page)
    const [vw, vh] = visibleSize(page)

    // bottom-left corner of the box, in visible points measured from the top-left
    const u = p.x * vw
    const v = (p.y + p.h) * vh
    const { x, y } =
      r === 90
        ? { x: crop.x + v, y: crop.y + u }
        : r === 180
          ? { x: crop.x + crop.width - u, y: crop.y + v }
          : r === 270
            ? { x: crop.x + crop.width - v, y: crop.y + crop.height - u }
            : { x: crop.x + u, y: crop.y + crop.height - v }

    page.drawImage(images.get(p.url)!, { x, y, width: p.w * vw, height: p.h * vh, rotate: degrees(r) })
  }
  return doc.save()
}

/** Like parseRanges but silently skips invalid parts (for live preview while typing). */
export function parseRangesLoose(input: string, pageCount: number): number[][] {
  const out: number[][] = []
  for (const part of input.split(',')) {
    try {
      out.push(...parseRanges(part, pageCount))
    } catch {
      /* skip */
    }
  }
  return out
}

/** [0,1,2,4] -> "1-3, 5" (sorted, 1-based) */
export function formatPages(indices: Iterable<number>): string {
  const s = [...new Set(indices)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < s.length; i++) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    parts.push(i === j ? `${s[i] + 1}` : `${s[i] + 1}-${s[j] + 1}`)
    i = j
  }
  return parts.join(', ')
}

/** Cut positions (cut after page index i) -> "1-3, 4-10, 11-57" covering every page. */
export function cutsToRanges(cuts: Iterable<number>, pageCount: number): string {
  const sorted = [...new Set(cuts)].filter((c) => c >= 0 && c < pageCount - 1).sort((a, b) => a - b)
  const parts: string[] = []
  let start = 0
  for (const c of [...sorted, pageCount - 1]) {
    parts.push(start === c ? `${start + 1}` : `${start + 1}-${c + 1}`)
    start = c + 1
  }
  return parts.join(', ')
}

/** Parse "1-3, 5, 8-10" into groups of 0-based page indices. Each comma part = one group. */
export function parseRanges(input: string, pageCount: number): number[][] {
  const groups: number[][] = []
  for (const raw of input.split(',')) {
    const part = raw.trim()
    if (!part) continue
    const m = part.match(/^(\d+)\s*(?:-\s*(\d+))?$/)
    if (!m) throw new Error(`Format salah: "${part}"`)
    const a = Number(m[1])
    const b = m[2] ? Number(m[2]) : a
    if (a < 1 || b < 1 || a > pageCount || b > pageCount)
      throw new Error(`Halaman di luar jangkauan (1-${pageCount}): "${part}"`)
    const group: number[] = []
    const step = a <= b ? 1 : -1
    for (let p = a; p !== b + step; p += step) group.push(p - 1)
    groups.push(group)
  }
  if (!groups.length) throw new Error('Isi rentang halaman dulu')
  return groups
}
