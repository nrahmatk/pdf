import { useMemo, useState } from 'react'
import { cutsToRanges, formatPages, parseRangesLoose } from './pdf'
import { Lightbox, PageCanvas, usePdfDoc } from './preview'

export type SplitMode = 'extract' | 'ranges' | 'each'

// Blue family, one colour per output file (cycled)
const GROUP_COLORS = ['#2563eb', '#0ea5e9', '#4f46e5', '#0891b2', '#1d4ed8', '#38bdf8']

const Check = () => (
  <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 6 9 17l-5-5" />
  </svg>
)
const Scissors = ({ className = 'size-3.5' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
  </svg>
)
const Zoom = () => (
  <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5M11 8v6M8 11h6" />
  </svg>
)

const chip =
  'cursor-pointer rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-semibold text-muted transition hover:border-b1 hover:text-b2'

export function SplitPreview({
  bytes,
  pages,
  mode,
  extractStr,
  setExtractStr,
  rangeStr,
  setRangeStr,
}: {
  bytes: ArrayBuffer
  pages: number
  mode: SplitMode
  extractStr: string
  setExtractStr: (s: string) => void
  rangeStr: string
  setRangeStr: (s: string) => void
}) {
  const doc = usePdfDoc(bytes)
  const [zoom, setZoom] = useState<number | null>(null)
  const [everyN, setEveryN] = useState('')

  const selected = useMemo(
    () => new Set(parseRangesLoose(extractStr, pages).flat()),
    [extractStr, pages],
  )

  // page index -> output file index (ranges / each modes)
  const groups = useMemo(() => {
    if (mode === 'each') return Array.from({ length: pages }, (_, i) => [i])
    const g = parseRangesLoose(rangeStr, pages)
    return g.length ? g : [Array.from({ length: pages }, (_, i) => i)]
  }, [mode, rangeStr, pages])

  const groupOf = useMemo(() => {
    const m = new Map<number, number>()
    groups.forEach((g, gi) => g.forEach((p) => m.has(p) || m.set(p, gi)))
    return m
  }, [groups])

  const cuts = useMemo(() => {
    const s = new Set<number>()
    for (let i = 0; i < pages - 1; i++) {
      const a = groupOf.get(i)
      const b = groupOf.get(i + 1)
      if (a !== undefined && b !== undefined && a !== b) s.add(i)
    }
    return s
  }, [groupOf, pages])

  const toggleSelect = (i: number) => {
    const next = new Set(selected)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    setExtractStr(formatPages(next))
  }

  const toggleCut = (i: number) => {
    const next = new Set(cuts)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    setRangeStr(next.size ? cutsToRanges(next, pages) : '')
  }

  const applyEveryN = (v: string) => {
    setEveryN(v)
    const n = Number(v)
    if (!Number.isInteger(n) || n < 1) return
    const c: number[] = []
    for (let i = n - 1; i < pages - 1; i += n) c.push(i)
    setRangeStr(c.length ? cutsToRanges(c, pages) : '')
  }

  const summary =
    mode === 'extract'
      ? selected.size
        ? `${selected.size} halaman dipilih, jadi 1 file`
        : 'Klik halaman yang mau diambil'
      : mode === 'each'
        ? `${pages} file, diunduh sebagai ZIP`
        : groups.length > 1
          ? `${groups.length} file: ${groups.map((g) => formatPages(g)).join(' | ')}`
          : 'Klik gunting di antara halaman untuk memotong'

  return (
    <div className="flex flex-col gap-3">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        {mode === 'extract' && (
          <>
            <button className={chip} onClick={() => setExtractStr(`1-${pages}`)}>
              Pilih semua
            </button>
            <button className={chip} onClick={() => setExtractStr('')} disabled={!selected.size}>
              Kosongkan
            </button>
          </>
        )}
        {mode === 'ranges' && (
          <>
            <label className="flex items-center gap-1.5 text-xs font-semibold text-muted">
              Potong tiap
              <input
                type="number"
                min={1}
                max={pages}
                value={everyN}
                onChange={(e) => applyEveryN(e.target.value)}
                placeholder="N"
                className="w-14 rounded-lg border border-line bg-white px-2 py-1.5 text-center text-xs text-ink focus:border-b1 focus:ring-4 focus:ring-b1/20 focus:outline-none"
              />
              halaman
            </label>
            {cuts.size > 0 && (
              <button
                className={chip}
                onClick={() => {
                  setRangeStr('')
                  setEveryN('')
                }}
              >
                Hapus semua potongan
              </button>
            )}
          </>
        )}
        <span className="ml-auto text-xs font-medium text-muted">{summary}</span>
      </div>

      {/* page grid */}
      <div className="max-h-[440px] overflow-y-auto rounded-2xl border border-line bg-paper px-6 py-4 [scrollbar-width:thin]">
        <div className="grid grid-cols-3 gap-x-5 gap-y-4 sm:grid-cols-4">
          {Array.from({ length: pages }, (_, i) => {
            const gi = groupOf.get(i)
            const color = gi !== undefined ? GROUP_COLORS[gi % GROUP_COLORS.length] : undefined
            const isSel = selected.has(i)
            const dim =
              (mode === 'extract' && selected.size > 0 && !isSel) ||
              (mode === 'ranges' && gi === undefined)
            const firstOfGroup = gi !== undefined && groups[gi]?.[0] === i
            const showGroups = mode !== 'extract' && groups.length > 1

            return (
              <div key={i} className="relative">
                <button
                  type="button"
                  onClick={() => (mode === 'extract' ? toggleSelect(i) : setZoom(i))}
                  aria-pressed={mode === 'extract' ? isSel : undefined}
                  aria-label={`Halaman ${i + 1}`}
                  className={`group relative block aspect-[3/4] w-full cursor-pointer rounded-xl border-2 bg-white p-1.5 transition ${
                    mode === 'extract' && isSel
                      ? 'border-b2 ring-4 ring-b2/15'
                      : 'border-transparent hover:border-[#cfccc2]'
                  } ${dim ? 'opacity-45 hover:opacity-80' : ''}`}
                  style={showGroups && color ? { borderColor: color } : undefined}
                >
                  <PageCanvas doc={doc} index={i} width={140} />

                  {mode === 'extract' && (
                    <span
                      className={`absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full border-2 transition ${
                        isSel ? 'border-b2 bg-b2 text-white' : 'border-[#cfccc2] bg-white/90 text-transparent'
                      }`}
                    >
                      <Check />
                    </span>
                  )}

                  {showGroups && firstOfGroup && color && (
                    <span
                      className="absolute top-1.5 left-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold text-white"
                      style={{ background: color }}
                    >
                      File {gi! + 1}
                    </span>
                  )}
                </button>

                {mode === 'extract' && (
                  <button
                    type="button"
                    onClick={() => setZoom(i)}
                    aria-label={`Perbesar halaman ${i + 1}`}
                    className="absolute bottom-7 left-2 grid size-6 cursor-pointer place-items-center rounded-full bg-white/95 text-muted opacity-0 shadow transition hover:text-b2 focus-visible:opacity-100 [div:hover>&]:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <Zoom />
                  </button>
                )}

                <div className="mt-1 text-center text-xs font-semibold text-muted tabular-nums">{i + 1}</div>

                {/* cut toggle between this page and the next */}
                {mode === 'ranges' && i < pages - 1 && (
                  <button
                    type="button"
                    onClick={() => toggleCut(i)}
                    aria-pressed={cuts.has(i)}
                    aria-label={`${cuts.has(i) ? 'Hapus potongan' : 'Potong'} setelah halaman ${i + 1}`}
                    title={cuts.has(i) ? 'Hapus potongan' : `Potong setelah halaman ${i + 1}`}
                    className={`absolute top-[calc((100%-1.25rem)/2)] -right-6 z-10 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full transition ${
                      cuts.has(i)
                        ? 'bg-b2 text-white shadow-[0_4px_12px_-2px_rgb(37_99_235/0.6)]'
                        : 'bg-white text-muted/60 shadow-sm ring-1 ring-line hover:scale-110 hover:text-b2 hover:ring-b1'
                    }`}
                  >
                    <Scissors />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* typed input, kept in sync with the grid */}
      {mode !== 'each' && (
        <input
          aria-label="Halaman"
          value={mode === 'extract' ? extractStr : rangeStr}
          onChange={(e) => (mode === 'extract' ? setExtractStr : setRangeStr)(e.target.value)}
          placeholder={
            mode === 'extract' ? 'atau ketik halaman, contoh: 1-3, 5, 8-10' : 'atau ketik rentang, contoh: 1-5, 6-20, 21-57'
          }
          className="rounded-xl border border-line bg-white px-3.5 py-3 text-sm transition placeholder:text-muted/70 focus:border-b1 focus:ring-4 focus:ring-b1/20 focus:outline-none"
        />
      )}

      {zoom !== null && (
        <Lightbox
          doc={doc}
          index={zoom}
          count={pages}
          onIndex={setZoom}
          onClose={() => setZoom(null)}
          footer={
            mode === 'extract' ? (
              <button
                onClick={() => toggleSelect(zoom)}
                className={`cursor-pointer rounded-full px-3 py-1.5 text-sm font-semibold transition ${
                  selected.has(zoom) ? 'bg-b2 text-white' : 'bg-white/90 hover:bg-white'
                }`}
              >
                {selected.has(zoom) ? 'Dipilih' : 'Pilih halaman ini'}
              </button>
            ) : mode === 'ranges' && zoom < pages - 1 ? (
              <button
                onClick={() => toggleCut(zoom)}
                className={`cursor-pointer rounded-full px-3 py-1.5 text-sm font-semibold transition ${
                  cuts.has(zoom) ? 'bg-b2 text-white' : 'bg-white/90 hover:bg-white'
                }`}
              >
                {cuts.has(zoom) ? 'Dipotong setelah halaman ini' : 'Potong setelah halaman ini'}
              </button>
            ) : null
          }
        />
      )}
    </div>
  )
}
