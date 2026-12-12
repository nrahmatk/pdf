import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

type Doc = pdfjs.PDFDocumentProxy

// One pdf.js load per file, shared between mounts. Destroyed shortly after the last
// user lets go, so a quick unmount/remount (React StrictMode) doesn't abort it.
const docs = new Map<
  ArrayBuffer,
  { task: pdfjs.PDFDocumentLoadingTask; refs: number; timer?: ReturnType<typeof setTimeout> }
>()

function acquire(bytes: ArrayBuffer) {
  let e = docs.get(bytes)
  if (!e) {
    e = { task: pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }), refs: 0 }
    docs.set(bytes, e)
  }
  clearTimeout(e.timer)
  e.refs++
  return e.task.promise
}

function release(bytes: ArrayBuffer) {
  const e = docs.get(bytes)
  if (!e || --e.refs > 0) return
  e.timer = setTimeout(() => {
    docs.delete(bytes)
    e.task.destroy()
  }, 1000)
}

/** Load a pdf.js document for previews. */
export function usePdfDoc(bytes: ArrayBuffer | null): Doc | null {
  const [doc, setDoc] = useState<Doc | null>(null)
  useEffect(() => {
    if (!bytes) return
    let active = true
    acquire(bytes)
      .then((d) => active && setDoc(d))
      .catch((e) => console.warn('Preview PDF gagal dimuat', e))
    return () => {
      active = false
      setDoc(null)
      release(bytes)
    }
  }, [bytes])
  return doc
}

/** Renders one page into a canvas, fit inside its parent. Lazy = only when scrolled into view. */
export function PageCanvas({
  doc,
  index,
  width,
  lazy = true,
}: {
  doc: Doc | null
  index: number
  width: number
  lazy?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [visible, setVisible] = useState(!lazy)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!lazy || !box.current) return
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setVisible(true)
          io.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    io.observe(box.current)
    return () => io.disconnect()
  }, [lazy])

  useEffect(() => {
    if (!visible || !doc) return
    let cancelled = false
    let task: ReturnType<pdfjs.PDFPageProxy['render']> | null = null
    setReady(false)
    doc.getPage(index + 1).then((page) => {
      const c = canvas.current
      if (cancelled || !c) return
      const base = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: (width * (window.devicePixelRatio || 1)) / base.width })
      c.width = Math.floor(viewport.width)
      c.height = Math.floor(viewport.height)
      task = page.render({ canvas: c, viewport })
      task.promise.then(() => !cancelled && setReady(true)).catch((e) => e?.name !== "RenderingCancelledException" && console.warn("render", e))
    })
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [visible, doc, index, width])

  return (
    <div ref={box} className="grid size-full place-items-center">
      <canvas
        ref={canvas}
        className={`max-h-full max-w-full rounded-[3px] shadow-[0_1px_3px_rgb(12_26_58/0.18)] transition-opacity duration-200 ${
          ready ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {!ready && <div className="absolute inset-3 animate-pulse rounded bg-soft" />}
    </div>
  )
}

/** Full-size page viewer with prev / next. */
export function Lightbox({
  doc,
  index,
  count,
  onIndex,
  onClose,
  footer,
}: {
  doc: Doc | null
  index: number
  count: number
  onIndex: (i: number) => void
  onClose: () => void
  footer?: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1)
      if (e.key === 'ArrowRight' && index < count - 1) onIndex(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, count, onIndex, onClose])

  const nav =
    'grid size-11 flex-none cursor-pointer place-items-center rounded-full bg-white/90 text-ink shadow-lg transition hover:bg-white disabled:cursor-default disabled:opacity-30'

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-ink/70 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal
      aria-label={`Halaman ${index + 1}`}
    >
      <div className="flex w-full max-w-3xl flex-1 items-center gap-3 min-h-0" onClick={(e) => e.stopPropagation()}>
        <button className={nav} disabled={index === 0} onClick={() => onIndex(index - 1)} aria-label="Sebelumnya">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
        <div className="relative h-full min-h-0 flex-1">
          <PageCanvas key={index} doc={doc} index={index} width={900} lazy={false} />
        </div>
        <button className={nav} disabled={index === count - 1} onClick={() => onIndex(index + 1)} aria-label="Berikutnya">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>
      <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
        <span className="rounded-full bg-white px-3 py-1.5 text-sm font-semibold">
          Halaman {index + 1} dari {count}
        </span>
        {footer}
        <button
          onClick={onClose}
          className="cursor-pointer rounded-full bg-white/90 px-3 py-1.5 text-sm font-semibold transition hover:bg-white"
        >
          Tutup
        </button>
      </div>
    </div>,
    document.body,
  )
}
