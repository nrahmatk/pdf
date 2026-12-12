import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import type * as pdfjs from 'pdfjs-dist'
import { usePdfDoc } from './preview'
import type { Placement } from './pdf'
import {
  extractSignature,
  clearLegacyStorage,
  limitSaved,
  loadSource,
  type InkColor,
  type Signature,
  type SourceImage,
} from './signature'

const ZOOMS = [1, 1.5, 2] as const
const DEFAULT_W = 0.24 // new signature: 24% of the page width

const checker = {
  backgroundColor: '#fff',
  backgroundImage: 'repeating-conic-gradient(#efede7 0 25%, transparent 0 50%)',
  backgroundSize: '14px 14px',
}

const chip =
  'cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-semibold text-muted transition hover:border-b1 hover:text-b2 disabled:cursor-default disabled:opacity-40 disabled:hover:border-line disabled:hover:text-muted'
const nav =
  'grid size-8 cursor-pointer place-items-center rounded-lg border border-line bg-white text-muted transition hover:border-b1 hover:text-b2 disabled:cursor-default disabled:opacity-30 disabled:hover:border-line disabled:hover:text-muted'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/* ---------- making a signature from a photo ---------- */

function SignatureStudio({
  file,
  onCancel,
  onDone,
}: {
  file: File
  onCancel: () => void
  onDone: (sig: Signature) => void
}) {
  const [src, setSrc] = useState<SourceImage | null>(null)
  const [error, setError] = useState('')
  const [sensitivity, setSensitivity] = useState(0.5)
  const [color, setColor] = useState<InkColor>('black')

  useEffect(() => {
    let alive = true
    loadSource(file).then(
      (s) => alive && setSrc(s),
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    )
    return () => {
      alive = false
    }
  }, [file])

  const result = useMemo(() => (src ? extractSignature(src, { sensitivity, color }) : null), [src, sensitivity, color])

  return (
    <div className="animate-pop flex flex-col gap-3 rounded-xl border border-line bg-white p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm">Ambil tanda tangan dari foto</strong>
        <button type="button" className={chip} onClick={onCancel}>
          Batal
        </button>
      </div>

      <div
        className="grid min-h-[140px] place-items-center rounded-lg border border-line p-4 sm:min-h-[180px]"
        style={checker}
      >
        {error ? (
          <p className="text-center text-sm text-red-700">{error}</p>
        ) : !src ? (
          <span className="text-sm text-muted">Memproses foto…</span>
        ) : result ? (
          <img src={result.url} alt="Hasil tanda tangan" className="max-h-[200px] max-w-full object-contain" />
        ) : (
          <p className="max-w-xs text-center text-sm text-muted">
            Tidak ada goresan yang terdeteksi. Naikkan sensitivitas, atau pakai foto yang lebih jelas.
          </p>
        )}
      </div>

      {src && (
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-muted">
            <span className="flex justify-between">
              Sensitivitas <span className="font-normal">tipis ↔ tebal</span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={sensitivity}
              onChange={(e) => setSensitivity(Number(e.target.value))}
              className="w-full cursor-pointer accent-b2"
            />
          </label>
          <div className="flex gap-1.5" role="radiogroup" aria-label="Warna tinta">
            {(
              [
                ['black', 'Hitam', '#111118'],
                ['blue', 'Biru', '#1634aa'],
                ['original', 'Asli', null],
              ] as const
            ).map(([v, label, dot]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={color === v}
                onClick={() => setColor(v)}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  color === v ? 'border-b2 bg-soft text-b2' : 'border-line bg-white text-muted hover:border-[#cfccc2]'
                }`}
              >
                <span
                  className="size-3 rounded-full border border-black/10"
                  style={dot ? { background: dot } : { background: 'conic-gradient(#111118, #1634aa, #b42318, #111118)' }}
                />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted">
        Tips: tanda tangan di kertas putih polos, foto dari atas dengan cahaya terang. Latar kertas otomatis dibuang,
        hanya goresan tinta yang dipakai.
      </p>

      <button
        type="button"
        disabled={!result}
        onClick={() => result && onDone({ id: crypto.randomUUID(), url: result.url, ratio: result.width / result.height })}
        className="cursor-pointer rounded-xl bg-ink px-4 py-2.5 text-sm font-bold text-white transition hover:bg-ink/85 disabled:cursor-default disabled:bg-ink/15 disabled:text-ink/40"
      >
        Pakai tanda tangan ini
      </button>
    </div>
  )
}

/* ---------- placing it on the PDF ---------- */

type Drag = {
  id: string
  mode: 'move' | 'resize'
  startX: number
  startY: number
  box: Placement
}

export function SignPdf({
  bytes,
  pages,
  placements,
  setPlacements,
}: {
  bytes: ArrayBuffer
  pages: number
  placements: Placement[]
  setPlacements: (fn: (prev: Placement[]) => Placement[]) => void
}) {
  const doc = usePdfDoc(bytes)
  const [saved, setSaved] = useState<Signature[]>([])
  const [activeSig, setActiveSig] = useState<string | null>(null)
  const [studioFile, setStudioFile] = useState<File | null>(null)
  useEffect(clearLegacyStorage, [])
  const [page, setPage] = useState(0)
  const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1)
  const [frameW, setFrameW] = useState(0)
  const [size, setSize] = useState<{ tag: string; w: number; h: number } | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const drag = useRef<Drag | null>(null)

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const ro = new ResizeObserver(() => setFrameW(el.clientWidth - 32))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const width = Math.max(0, Math.floor(frameW * zoom))
  const tag = `${page}@${width}`
  const dims = size?.tag === tag ? size : null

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
      if (!cancelled) setSize({ tag: `${page}@${width}`, w: viewport.width, h: viewport.height })
    })().catch((e) => e?.name !== 'RenderingCancelledException' && console.warn('render', e))
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, page, width])

  const saveList = (list: Signature[]) => {
    setSaved(limitSaved(list))
  }

  const sig = saved.find((s) => s.id === activeSig) ?? null

  const place = (e: React.MouseEvent<HTMLDivElement>) => {
    if (selected) {
      setSelected(null)
      return
    }
    if (!sig || !dims || !sheet.current) return
    const r = sheet.current.getBoundingClientRect()
    const w = DEFAULT_W
    const h = ((w * dims.w) / sig.ratio) / dims.h
    const x = clamp((e.clientX - r.left) / dims.w - w / 2, 0, 1 - w)
    const y = clamp((e.clientY - r.top) / dims.h - h / 2, 0, Math.max(0, 1 - h))
    const id = crypto.randomUUID()
    setPlacements((prev) => [...prev, { id, page, url: sig.url, x, y, w, h }])
    setSelected(id)
  }

  const startDrag = (e: RPointerEvent, p: Placement, mode: Drag['mode']) => {
    e.stopPropagation()
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setSelected(p.id)
    drag.current = { id: p.id, mode, startX: e.clientX, startY: e.clientY, box: p }
  }

  const onDrag = (e: RPointerEvent) => {
    const d = drag.current
    if (!d || !dims) return
    const dx = (e.clientX - d.startX) / dims.w
    const dy = (e.clientY - d.startY) / dims.h
    const b = d.box
    setPlacements((prev) =>
      prev.map((p) => {
        if (p.id !== d.id) return p
        if (d.mode === 'move') {
          return { ...p, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) }
        }
        // resize from the bottom-right corner, keeping the signature's proportions
        const ratio = b.h / b.w
        const w = clamp(b.w + dx, 0.04, Math.min(1 - b.x, (1 - b.y) / ratio))
        return { ...p, w, h: w * ratio }
      }),
    )
  }

  const endDrag = () => {
    drag.current = null
  }

  const remove = (id: string) => {
    setPlacements((prev) => prev.filter((p) => p.id !== id))
    setSelected(null)
  }

  useEffect(() => {
    if (!selected) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select')) return
      if (e.key === 'Delete' || e.key === 'Backspace') remove(selected)
      if (e.key === 'Escape') setSelected(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onPage = placements.filter((p) => p.page === page)

  return (
    <div className="flex flex-col gap-3">
      {/* signatures */}
      {studioFile ? (
        <SignatureStudio
          key={studioFile.name + studioFile.lastModified}
          file={studioFile}
          onCancel={() => setStudioFile(null)}
          onDone={(s) => {
            saveList([s, ...saved])
            setActiveSig(s.id)
            setStudioFile(null)
          }}
        />
      ) : (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-muted">
            {saved.length ? 'Pilih tanda tangan, lalu klik di halaman untuk menempel' : 'Tanda tangan'}
          </span>
          <div className="-mx-1.5 flex gap-2 overflow-x-auto overflow-y-hidden px-1.5 pt-2 pb-1.5 [scrollbar-width:thin]">
            {saved.map((s) => (
              <div key={s.id} className="relative flex-none">
                <button
                  type="button"
                  onClick={() => setActiveSig(s.id)}
                  aria-pressed={activeSig === s.id}
                  className={`grid h-16 w-28 cursor-pointer place-items-center rounded-lg border-2 p-1.5 transition sm:h-[72px] sm:w-32 ${
                    activeSig === s.id ? 'border-b2' : 'border-line hover:border-[#cfccc2]'
                  }`}
                  style={checker}
                >
                  <img src={s.url} alt="Tanda tangan tersimpan" className="max-h-full max-w-full object-contain" />
                </button>
                <button
                  type="button"
                  aria-label="Hapus tanda tangan tersimpan"
                  title="Hapus tanda tangan"
                  onClick={() => {
                    saveList(saved.filter((x) => x.id !== s.id))
                    if (activeSig === s.id) setActiveSig(null)
                  }}
                  className="absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-full border border-line bg-white text-muted shadow-sm transition hover:text-red-600"
                >
                  <svg viewBox="0 0 24 24" className="size-3" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => picker.current?.click()}
              className="flex h-16 w-28 flex-none cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border-[1.5px] border-dashed border-[#cfccc2] text-xs font-semibold text-muted transition hover:border-b2 hover:text-b2 sm:h-[72px] sm:w-32"
            >
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
              Dari foto
            </button>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) setStudioFile(f)
                e.target.value = ''
              }}
            />
          </div>
        </div>
      )}

      {/* page */}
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
        <button
          className={`${chip} ml-auto`}
          disabled={!placements.length}
          onClick={() => {
            setPlacements(() => [])
            setSelected(null)
          }}
        >
          Hapus semua
        </button>
      </div>

      <div
        ref={frame}
        className="relative max-h-[560px] overflow-auto rounded-2xl border border-line bg-paper p-4 [scrollbar-gutter:stable] [scrollbar-width:thin]"
      >
        <div
          ref={sheet}
          onClick={place}
          className={`relative mx-auto w-fit touch-pan-y shadow-[0_1px_3px_rgb(12_26_58/0.18)] ${
            sig && !selected ? 'cursor-copy' : ''
          }`}
        >
          <canvas ref={canvas} className="block bg-white" />
          {!dims && <div className="absolute inset-0 animate-pulse bg-soft" />}

          {dims &&
            onPage.map((p) => {
              const isSel = selected === p.id
              return (
                <div
                  key={p.id}
                  onPointerDown={(e) => startDrag(e, p, 'move')}
                  onPointerMove={onDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute cursor-move touch-none select-none ${
                    isSel ? 'outline-2 outline-b2 outline-dashed' : 'hover:outline-1 hover:outline-b2/50 hover:outline-dashed'
                  }`}
                  style={{ left: p.x * dims.w, top: p.y * dims.h, width: p.w * dims.w, height: p.h * dims.h }}
                >
                  <img src={p.url} alt="" draggable={false} className="pointer-events-none size-full" />
                  {isSel && (
                    <>
                      <button
                        type="button"
                        aria-label="Hapus tanda tangan dari halaman"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          remove(p.id)
                        }}
                        className="absolute -top-3 -right-3 grid size-6 cursor-pointer place-items-center rounded-full bg-ink text-white shadow"
                      >
                        <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                          <path d="M18 6 6 18M6 6l12 12" />
                        </svg>
                      </button>
                      <span
                        role="slider"
                        aria-label="Ubah ukuran"
                        aria-valuenow={Math.round(p.w * 100)}
                        onPointerDown={(e) => startDrag(e, p, 'resize')}
                        onPointerMove={onDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        className="absolute -right-2 -bottom-2 size-4 cursor-nwse-resize touch-none rounded-full border-2 border-white bg-b2 shadow"
                      />
                    </>
                  )}
                </div>
              )
            })}
        </div>
      </div>

      <p className="text-xs text-muted">
        {placements.length
          ? `${placements.length} tanda tangan ditempel${onPage.length ? `, ${onPage.length} di halaman ini` : ''}. Geser untuk memindah, tarik titik biru untuk mengubah ukuran.`
          : sig
            ? 'Klik di halaman, di tempat tanda tangan mau ditaruh.'
            : 'Buat tanda tangan dari foto dulu. Tidak disimpan, hilang saat halaman ditutup.'}
      </p>
    </div>
  )
}
