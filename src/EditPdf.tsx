import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { TextItem } from 'pdfjs-dist/types/src/display/api'
import { usePdfDoc } from './preview'
import type { FontFamily, RGB, TextEdit } from './pdf'

/** Edits keyed by "page:itemIndex", each remembering the text it replaced. */
export type EditMap = Record<string, TextEdit & { original: string }>

interface Item {
  key: string
  str: string
  /** on-screen box, CSS px relative to the page */
  left: number
  top: number
  width: number
  height: number
  fontPx: number
  /** everything needed to write the replacement, minus the text */
  base: Omit<TextEdit, 'text'>
}

const CSS_FONT: Record<FontFamily, string> = {
  sans: 'Helvetica, Arial, sans-serif',
  serif: '"Times New Roman", Times, serif',
  mono: '"Courier New", Courier, monospace',
}

const ZOOMS = [1, 1.5, 2] as const

let measureCtx: CanvasRenderingContext2D | null = null
function textWidth(text: string, font: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')
  if (!measureCtx) return 0
  measureCtx.font = font
  return measureCtx.measureText(text).width
}

function familyOf(...hints: (string | undefined)[]): FontFamily {
  const h = hints.filter(Boolean).join(' ').toLowerCase()
  if (/mono|courier|consol/.test(h)) return 'mono'
  if (/sans|arial|helvetica|calibri|verdana|tahoma/.test(h)) return 'sans'
  if (/serif|times|roman|georgia|cambria|garamond|book/.test(h)) return 'serif'
  return 'sans'
}

/** Background = most common colour in the box, text = the pixel furthest from it. */
function sampleColors(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): [RGB, RGB] {
  const sx = Math.max(0, Math.floor(x))
  const sy = Math.max(0, Math.floor(y))
  const sw = Math.max(1, Math.min(ctx.canvas.width - sx, Math.ceil(w)))
  const sh = Math.max(1, Math.min(ctx.canvas.height - sy, Math.ceil(h)))
  const { data } = ctx.getImageData(sx, sy, sw, sh)

  const counts = new Map<number, number>()
  for (let i = 0; i < data.length; i += 4) {
    const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  let bgKey = 0
  let best = -1
  for (const [k, n] of counts) if (n > best) [bgKey, best] = [k, n]
  const bg: RGB = [((bgKey >> 10) & 31) * 8 + 4, ((bgKey >> 5) & 31) * 8 + 4, (bgKey & 31) * 8 + 4]
  // snap near-white to pure white so the patch is invisible on plain paper
  if (bg.every((v) => v >= 244)) bg.fill(255)

  let fg: RGB = [0, 0, 0]
  let far = 0
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2])
    if (d > far) [far, fg] = [d, [data[i], data[i + 1], data[i + 2]]]
  }
  return [bg, far < 60 ? [0, 0, 0] : fg]
}

const rgbCss = (c: RGB) => `rgb(${c[0]} ${c[1]} ${c[2]})`

const chip =
  'cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-semibold text-muted transition hover:border-b1 hover:text-b2 disabled:cursor-default disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted'

export function EditPdf({
  bytes,
  pages,
  edits,
  setEdits,
}: {
  bytes: ArrayBuffer
  pages: number
  edits: EditMap
  setEdits: (fn: (prev: EditMap) => EditMap) => void
}) {
  const doc = usePdfDoc(bytes)
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1)
  const [frameW, setFrameW] = useState(0)
  // tagged with the render they belong to, so a stale page never shows while the next one loads
  const [loaded, setLoaded] = useState<{ tag: string; items: Item[] } | null>(null)
  const [activeKey, setActive] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const ro = new ResizeObserver(() => setFrameW(el.clientWidth - 32))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const width = Math.max(0, Math.floor(frameW * zoom))
  const tag = `${page}@${width}`
  const items = loaded?.tag === tag ? loaded.items : null
  const active = items ? activeKey : null

  // render the page, then read its text with position, font and colour
  useEffect(() => {
    if (!doc || !width) return
    let cancelled = false
    let task: ReturnType<pdfjs.PDFPageProxy['render']> | null = null
    ;(async () => {
      const p = await doc.getPage(page + 1)
      const c = canvas.current
      if (cancelled || !c) return
      const dpr = window.devicePixelRatio || 1
      const scale = width / p.getViewport({ scale: 1 }).width
      const viewport = p.getViewport({ scale })
      const pixels = p.getViewport({ scale: scale * dpr })
      c.width = Math.floor(pixels.width)
      c.height = Math.floor(pixels.height)
      c.style.width = `${viewport.width}px`
      c.style.height = `${viewport.height}px`
      task = p.render({ canvas: c, viewport: pixels })
      await task.promise
      const content = await p.getTextContent()
      if (cancelled) return
      const ctx = c.getContext('2d', { willReadFrequently: true })!

      const out: Item[] = []
      content.items.forEach((raw, i) => {
        if (!('str' in raw)) return
        const it = raw as TextItem
        if (!it.str.trim() || it.width <= 0) return
        const tx = pdfjs.Util.transform(viewport.transform, it.transform)
        // only text that reads left-to-right, upright on screen
        if (Math.abs(tx[1]) > 0.01 * Math.abs(tx[0]) || Math.abs(tx[2]) > 0.01 * Math.abs(tx[3]) || tx[0] <= 0) return

        const style = content.styles[it.fontName]
        let ascent = style?.ascent ?? 0
        let descent = style?.descent ?? 0
        if (!(ascent > 0.5 && ascent < 1.3)) ascent = 0.85
        if (!(descent < 0 && descent > -0.5)) descent = -0.22

        const fontPx = Math.abs(tx[3])
        const left = tx[4]
        const top = tx[5] - ascent * fontPx
        const w = it.width * scale
        const h = (ascent - descent) * fontPx

        let bold = false
        let italic = false
        let fallback: string | undefined
        if (p.commonObjs.has(it.fontName)) {
          const f = p.commonObjs.get(it.fontName) as { bold?: boolean; black?: boolean; italic?: boolean; fallbackName?: string }
          bold = !!(f.bold || f.black)
          italic = !!f.italic
          fallback = f.fallbackName
        }
        const [background, color] = sampleColors(ctx, left * dpr, top * dpr, w * dpr, h * dpr)
        const [a, b, cc, d, e, f] = it.transform

        out.push({
          key: `${page}:${i}`,
          str: it.str,
          left,
          top,
          width: w,
          height: h,
          fontPx,
          base: {
            page,
            x: e,
            y: f,
            angle: (Math.atan2(b, a) * 180) / Math.PI,
            size: Math.hypot(cc, d),
            width: it.width,
            ascent,
            descent,
            family: familyOf(fallback, style?.fontFamily, it.fontName),
            bold,
            italic,
            color,
            background,
          },
        })
      })
      setLoaded({ tag: `${page}@${width}`, items: out })
      setActive(null)
    })().catch((e) => e?.name !== 'RenderingCancelledException' && console.warn('render', e))
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, page, width])

  const begin = (it: Item) => {
    setActive(it.key)
    setDraft(edits[it.key]?.text ?? it.str)
  }

  const commit = (it: Item) => {
    setActive(null)
    setEdits((prev) => {
      const next = { ...prev }
      if (draft === it.str) delete next[it.key]
      else next[it.key] = { ...it.base, text: draft, original: it.str }
      return next
    })
  }

  const count = Object.keys(edits).length
  const onPage = Object.values(edits).filter((e) => e.page === page).length
  const nav =
    'grid size-8 cursor-pointer place-items-center rounded-lg border border-line bg-white text-muted transition hover:border-b1 hover:text-b2 disabled:cursor-default disabled:opacity-30 disabled:hover:border-line disabled:hover:text-muted'

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <button className={nav} disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Halaman sebelumnya">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <span className="min-w-[88px] text-center text-xs font-semibold text-muted tabular-nums">
          Halaman {page + 1} / {pages}
        </span>
        <button className={nav} disabled={page === pages - 1} onClick={() => setPage(page + 1)} aria-label="Halaman berikutnya">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="m9 18 6-6-6-6" /></svg>
        </button>
        <div className="ml-1 flex rounded-lg border border-line bg-white p-0.5">
          {ZOOMS.map((z) => (
            <button
              key={z}
              onClick={() => setZoom(z)}
              className={`cursor-pointer rounded-md px-2 py-1 text-xs font-semibold tabular-nums transition ${
                zoom === z ? 'bg-soft text-b2' : 'text-muted hover:text-ink'
              }`}
            >
              {z * 100}%
            </button>
          ))}
        </div>
        <button className={`${chip} ml-auto`} disabled={!count} onClick={() => setEdits(() => ({}))}>
          Batalkan semua
        </button>
      </div>

      <div
        ref={frame}
        className="relative max-h-[560px] overflow-auto rounded-2xl border border-line bg-paper p-4 [scrollbar-gutter:stable] [scrollbar-width:thin]"
      >
        <div className="relative mx-auto w-fit shadow-[0_1px_3px_rgb(12_26_58/0.18)]">
          <canvas ref={canvas} className="block bg-white" />
          {items === null && <div className="absolute inset-0 animate-pulse bg-soft" />}

          {items?.map((it) => {
            const edit = edits[it.key]
            const style = {
              left: it.left,
              top: it.top,
              minWidth: it.width,
              height: it.height,
            }
            const fam = edit?.family ?? it.base.family
            const font = `${it.base.italic ? 'italic ' : ''}${it.base.bold ? '700' : '400'} ${it.fontPx}px ${CSS_FONT[fam]}`

            if (active === it.key)
              return (
                <input
                  key={it.key}
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onBlur={() => commit(it)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      setDraft(edits[it.key]?.text ?? it.str)
                      setActive(null)
                    }
                  }}
                  className="absolute z-20 rounded-[2px] bg-white px-0 outline-2 outline-b2 ring-4 ring-b2/20"
                  style={{
                    ...style,
                    width: Math.max(it.width, textWidth(draft, font) + it.fontPx),
                    font,
                    lineHeight: `${it.height}px`,
                    color: rgbCss(it.base.color),
                  }}
                />
              )

            return (
              <button
                key={it.key}
                type="button"
                title={edit ? `Asli: ${edit.original}` : 'Klik untuk edit'}
                onClick={() => begin(it)}
                className={`absolute cursor-text rounded-[2px] p-0 text-left whitespace-pre transition-colors ${
                  edit
                    ? 'z-10 outline-1 outline-offset-1 outline-b2 outline-dashed'
                    : 'hover:bg-b2/12 hover:outline-1 hover:outline-b2/60'
                }`}
                style={
                  edit
                    ? {
                        ...style,
                        font,
                        lineHeight: `${it.height}px`,
                        color: rgbCss(edit.color),
                        background: rgbCss(edit.background),
                      }
                    : { ...style, width: it.width }
                }
              >
                {edit ? edit.text : null}
              </button>
            )
          })}

          {items?.length === 0 && (
            <div className="absolute inset-x-4 top-4 rounded-xl bg-white/95 px-3.5 py-2.5 text-center text-sm text-muted shadow">
              Tidak ada teks yang bisa diedit di halaman ini. Kemungkinan halaman ini hasil scan (gambar).
            </div>
          )}
        </div>
      </div>

      <p className="text-xs text-muted">
        {count
          ? `${count} teks diubah${onPage ? `, ${onPage} di halaman ini` : ''}. Arahkan kursor ke teks bergaris untuk melihat aslinya.`
          : 'Klik teks yang mau diubah, lalu tekan Enter. Kosongkan untuk menghapus teks itu. Bagian lain tidak diubah.'}
      </p>
    </div>
  )
}
