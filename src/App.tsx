import { useRef, useState, type ReactNode } from 'react'
import JSZip from 'jszip'
import {
  PAPER_SIZES,
  applySignatures,
  applyTextEdits,
  extractPages,
  loadPdf,
  mergePdfs,
  parseRanges,
  type Orientation,
  type PageOptions,
  type PaperSize,
  type Placement,
} from './pdf'
import { SplitPreview, type SplitMode } from './SplitPreview'
import { EditPdf, type EditMap } from './EditPdf'
import { SignPdf } from './SignPdf'

interface Item {
  id: string
  name: string
  bytes: ArrayBuffer
  pages: number
}

type Tab = 'merge' | 'split' | 'edit' | 'sign'
const TABS: Tab[] = ['merge', 'split', 'edit', 'sign']

const STUDIO_URL = 'https://aitostudio.web.app/'
const baseName = (n: string) => n.replace(/\.pdf$/i, '')

function download(data: Uint8Array | Blob, filename: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function readFiles(list: FileList | File[]): Promise<Item[]> {
  const pdfs = Array.from(list).filter(
    (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'),
  )
  if (!pdfs.length) throw new Error('Hanya file PDF yang bisa dipakai.')
  const items: Item[] = []
  for (const f of pdfs) {
    const bytes = await f.arrayBuffer()
    try {
      const doc = await loadPdf(bytes.slice(0))
      items.push({ id: crypto.randomUUID(), name: f.name, bytes, pages: doc.getPageCount() })
    } catch (e) {
      throw new Error(
        String(e).includes('encrypted')
          ? `${f.name} dikunci password. Buka kuncinya dulu, lalu coba lagi.`
          : `${f.name} tidak bisa dibaca. Pastikan filenya PDF yang utuh.`,
        { cause: e },
      )
    }
  }
  return items
}

/* ---------- icons ---------- */

function Svg({ children, className = 'size-4' }: { children: ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {children}
    </svg>
  )
}

const Icon = {
  merge: (
    <Svg className="size-[18px]">
      <path d="m8 6 4-4 4 4" />
      <path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22" />
      <path d="m20 22-5-5" />
    </Svg>
  ),
  split: (
    <Svg className="size-[18px]">
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
    </Svg>
  ),
  sign: (
    <Svg className="size-[18px]">
      <path d="M3 17c3-1 4.5-9 7-9 2 0-1 9 1.5 9 1.6 0 2.4-4 4-4 1.2 0 1 3 2.5 3 .8 0 1.5-.6 3-1.5" />
      <path d="M3 21h18" />
    </Svg>
  ),
  edit: (
    <Svg className="size-[18px]">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </Svg>
  ),
  upload: (
    <Svg className="size-[26px]">
      <path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5" />
      <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </Svg>
  ),
  plus: (
    <Svg className="size-5">
      <path d="M12 5v14M5 12h14" />
    </Svg>
  ),
  file: (
    <Svg className="size-[18px]">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </Svg>
  ),
  lock: (
    <Svg className="size-3.5">
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </Svg>
  ),
  up: (
    <Svg>
      <path d="m18 15-6-6-6 6" />
    </Svg>
  ),
  down: (
    <Svg>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  ),
  x: (
    <Svg>
      <path d="M18 6 6 18M6 6l12 12" />
    </Svg>
  ),
}

/* ---------- pieces ---------- */

function DropZone({
  multiple,
  compact,
  onFiles,
}: {
  multiple: boolean
  compact: boolean
  onFiles: (files: FileList) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <button
      type="button"
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files)
      }}
      className={`group flex w-full cursor-pointer flex-col items-center gap-1.5 rounded-2xl border-[1.5px] border-dashed text-center transition-all duration-200 ${
        over
          ? 'border-b2 bg-soft'
          : 'border-[#cfccc2] bg-paper/60 hover:border-b2 hover:bg-soft'
      } ${compact ? 'flex-row justify-center gap-2.5 px-4 py-3 sm:py-4' : 'px-4 py-5 sm:py-8'}`}
    >
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        multiple={multiple}
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files)
          e.target.value = ''
        }}
      />
      {compact ? (
        <>
          <span className="text-b2">{Icon.plus}</span>
          <span className="font-bold text-b2">Tambah file lain</span>
        </>
      ) : (
        <>
          <span className="mb-1 grid size-11 place-items-center sm:mb-2 sm:size-14 rounded-xl border border-line bg-white text-muted transition-transform duration-200 group-hover:-translate-y-0.5">
            {Icon.upload}
          </span>
          <strong className="font-bold">
            {over ? 'Lepaskan di sini' : multiple ? 'Tarik file PDF ke sini' : 'Tarik satu file PDF ke sini'}
          </strong>
          <small className="text-sm text-muted">atau klik untuk pilih file</small>
        </>
      )}
    </button>
  )
}

function Select<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
}) {
  return (
    <label className="flex flex-col gap-1 text-xs font-semibold text-muted sm:gap-1.5 sm:text-sm">
      {label}
      <span className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value as T)}
          className="w-full cursor-pointer appearance-none rounded-xl border border-line bg-white py-2 pr-8 pl-3 text-sm sm:py-2.5 sm:pr-9 sm:pl-3.5 font-semibold text-ink transition hover:border-[#cfccc2] focus:border-b2 focus:ring-4 focus:ring-b2/15 focus:outline-none"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted">
          {Icon.down}
        </span>
      </span>
    </label>
  )
}

const IconBtn = ({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    onClick={onClick}
    disabled={disabled}
    className="grid size-7 flex-none cursor-pointer place-items-center rounded-lg text-muted transition-colors hover:bg-soft hover:text-ink disabled:cursor-default disabled:opacity-25 disabled:hover:bg-transparent"
  >
    {children}
  </button>
)

/* ---------- app ---------- */

export default function App() {
  const [tab, setTab] = useState<Tab>('merge')
  const [items, setItems] = useState<Item[]>([])
  const [splitFile, setSplitFile] = useState<Item | null>(null)
  const [splitMode, setSplitMode] = useState<SplitMode>('extract')
  const [extractStr, setExtractStr] = useState('')
  const [rangeStr, setRangeStr] = useState('')
  const [size, setSize] = useState<PaperSize>('original')
  const [orientation, setOrientation] = useState<Orientation>('original')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const [editFile, setEditFile] = useState<Item | null>(null)
  const [edits, setEdits] = useState<EditMap>({})
  const [signFile, setSignFile] = useState<Item | null>(null)
  const [placements, setPlacements] = useState<Placement[]>([])

  const opts: PageOptions = { size, orientation }

  const run = async (fn: () => Promise<void>) => {
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const addMergeFiles = (files: FileList) =>
    run(async () => {
      const added = await readFiles(files)
      setItems((prev) => [...prev, ...added])
    })

  const setSplit = (files: FileList) =>
    run(async () => {
      const [first] = await readFiles([files[0]])
      if (first) {
        setSplitFile(first)
        setExtractStr('')
        setRangeStr('')
      }
    })

  const setEdit = (files: FileList) =>
    run(async () => {
      const [first] = await readFiles([files[0]])
      if (first) {
        setEditFile(first)
        setEdits({})
      }
    })

  const setSign = (files: FileList) =>
    run(async () => {
      const [first] = await readFiles([files[0]])
      if (first) {
        setSignFile(first)
        setPlacements([])
      }
    })

  const doSign = () =>
    run(async () => {
      if (!signFile) return
      const out = await applySignatures(signFile.bytes.slice(0), placements)
      download(out, `${baseName(signFile.name)}_ttd.pdf`)
    })

  const doEdit = () =>
    run(async () => {
      if (!editFile) return
      const out = await applyTextEdits(editFile.bytes.slice(0), Object.values(edits))
      download(out, `${baseName(editFile.name)}_edit.pdf`)
    })

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return
    setItems((prev) => {
      const next = [...prev]
      const [it] = next.splice(from, 1)
      next.splice(to, 0, it)
      return next
    })
  }

  const doMerge = () =>
    run(async () => {
      download(await mergePdfs(items.map((i) => i.bytes.slice(0)), opts), 'gabungan.pdf')
    })

  const doSplit = () =>
    run(async () => {
      if (!splitFile) return
      const name = baseName(splitFile.name)
      const src = () => splitFile.bytes.slice(0)

      if (splitMode === 'extract') {
        const indices = parseRanges(extractStr, splitFile.pages).flat()
        download(await extractPages(src(), indices, opts), `${name}_halaman.pdf`)
        return
      }

      const groups =
        splitMode === 'each'
          ? Array.from({ length: splitFile.pages }, (_, i) => [i])
          : parseRanges(rangeStr, splitFile.pages)

      const label = (g: number[]) =>
        g.length === 1 ? `${g[0] + 1}` : `${g[0] + 1}-${g[g.length - 1] + 1}`

      if (groups.length === 1) {
        download(await extractPages(src(), groups[0], opts), `${name}_${label(groups[0])}.pdf`)
        return
      }
      const zip = new JSZip()
      for (const g of groups) zip.file(`${name}_${label(g)}.pdf`, await extractPages(src(), g, opts))
      download(await zip.generateAsync({ type: 'blob' }), `${name}_split.zip`)
    })

  const editCount = Object.keys(edits).length
  const totalPages = items.reduce((n, i) => n + i.pages, 0)
  const splitReady =
    !!splitFile &&
    (splitMode === 'each' ||
      (splitMode === 'extract' && !!extractStr.trim()) ||
      (splitMode === 'ranges' && !!rangeStr.trim()))

  const row = (it: Item, children: ReactNode, lead?: ReactNode) => (
    <div className="animate-pop flex items-center gap-2.5 rounded-xl border border-line bg-white px-3 py-2.5 transition hover:border-[#cfccc2]">
      {lead}
      <span className="grid size-[34px] flex-none place-items-center rounded-lg bg-soft text-b2">
        {Icon.file}
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={it.name}>
        {it.name}
      </span>
      <span className="rounded-full bg-soft px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-b2">
        {it.pages} hal
      </span>
      {children}
    </div>
  )

  const primary =
    'w-full cursor-pointer rounded-xl bg-b2 px-4 py-3 text-[15px] sm:py-3.5 sm:text-base font-bold text-white shadow-[0_1px_0_rgb(255_255_255/0.25)_inset,0_8px_20px_-8px_rgb(35_71_230/0.7)] transition hover:bg-[#1a3bd0] active:translate-y-px disabled:cursor-default disabled:bg-ink/15 disabled:text-ink/40 disabled:shadow-none'
  return (
    <div className="mx-auto flex min-h-screen max-w-[960px] flex-col px-3 pt-3 pb-5 sm:px-8 sm:pt-5 sm:pb-8">
      <header className="flex items-center justify-between py-2">
        <a href="/" className="flex items-center gap-2.5 font-display text-lg font-extrabold tracking-normal sm:text-[22px]">
          <img src="/favicon.svg?v=2" alt="" className="size-8 sm:size-9" />
          <span>PDF<span className="text-b2">.studio</span></span>
        </a>
        <a
          href={STUDIO_URL}
          target="_blank"
          rel="noopener"
          className="rounded-full border border-line bg-white px-3 py-1 text-xs text-muted transition hover:border-ink/30 sm:px-3.5 sm:py-1.5 sm:text-[13px]"
        >
          by <b className="text-ink">aitostudio</b>
        </a>
      </header>

      <div className="flex flex-1 flex-col items-center gap-4 py-4 sm:gap-6 sm:py-10">
        <div className="text-center">
          <h1 className="font-display text-[clamp(19px,3vw,30px)] leading-tight font-bold tracking-[-0.02em]">
            Gabung, pisah, edit &amp; tanda tangan PDF, <span className="text-b2">tanpa mengubah isinya.</span>
          </h1>
          <p className="mt-1 text-xs text-muted sm:mt-1.5 sm:text-sm">Cepat, gratis, dan langsung di browser kamu.</p>
        </div>

      <main className="flex w-full flex-col gap-3 rounded-2xl border border-line bg-white p-3 sm:gap-4 sm:rounded-3xl sm:p-5 shadow-[0_1px_2px_rgb(20_22_31/0.05),0_24px_48px_-24px_rgb(20_22_31/0.18)] ">
        {/* tabs */}
        <div className="relative mx-auto flex w-full max-w-md rounded-xl bg-paper p-1" role="tablist">
          <span
            className="absolute inset-y-1 left-1 w-[calc((100%-8px)/4)] rounded-lg bg-white shadow-[0_1px_3px_rgb(20_22_31/0.12)] transition-transform duration-300 ease-[cubic-bezier(.3,.7,.3,1)]"
            style={{ transform: `translateX(${TABS.indexOf(tab) * 100}%)` }}
          />
          {(
            [
              ['merge', 'Gabung', Icon.merge],
              ['split', 'Pisah', Icon.split],
              ['edit', 'Edit', Icon.edit],
              ['sign', 'TTD', Icon.sign],
            ] as const
          ).map(([v, label, icon]) => (
            <button
              key={v}
              role="tab"
              aria-selected={tab === v}
              onClick={() => {
                setTab(v)
                setError('')
              }}
              className={`relative flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg p-2 text-sm font-semibold sm:gap-2 sm:p-2.5 sm:text-base transition-colors ${
                tab === v ? 'text-b2' : 'text-muted hover:text-ink'
              }`}
            >
              <span className="max-sm:hidden">{icon}</span>
              {label}
            </button>
          ))}
        </div>

        {tab === 'merge' ? (
          <section className="flex flex-col gap-3">
            {items.length > 0 && (
              <div className="flex flex-col gap-2">
                {items.map((it, i) => (
                  <div
                    key={it.id}
                    draggable
                    onDragStart={() => setDragFrom(i)}
                    onDragEnd={() => setDragFrom(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      if (dragFrom !== null) move(dragFrom, i)
                      setDragFrom(null)
                    }}
                    className={`cursor-grab active:cursor-grabbing ${dragFrom === i ? 'opacity-40' : ''}`}
                  >
                    {row(
                      it,
                      <>
                        <IconBtn label="Naikkan" onClick={() => move(i, i - 1)} disabled={i === 0}>
                          {Icon.up}
                        </IconBtn>
                        <IconBtn
                          label="Turunkan"
                          onClick={() => move(i, i + 1)}
                          disabled={i === items.length - 1}
                        >
                          {Icon.down}
                        </IconBtn>
                        <IconBtn
                          label="Hapus"
                          onClick={() => setItems((p) => p.filter((x) => x.id !== it.id))}
                        >
                          {Icon.x}
                        </IconBtn>
                      </>,
                      <span className="min-w-3.5 text-xs font-bold text-muted tabular-nums">{i + 1}</span>,
                    )}
                  </div>
                ))}
              </div>
            )}
            <DropZone multiple compact={items.length > 0} onFiles={addMergeFiles} />
          </section>
        ) : tab === 'sign' ? (
          <section className="flex flex-col gap-3">
            {!signFile ? (
              <DropZone multiple={false} compact={false} onFiles={setSign} />
            ) : (
              <>
                {row(
                  signFile,
                  <IconBtn
                    label="Ganti file"
                    onClick={() => {
                      if (placements.length && !confirm('Tanda tangan yang sudah ditempel akan hilang. Ganti file?')) return
                      setSignFile(null)
                      setPlacements([])
                    }}
                  >
                    {Icon.x}
                  </IconBtn>,
                )}
                <SignPdf key={signFile.id} bytes={signFile.bytes} pages={signFile.pages} placements={placements} setPlacements={setPlacements} />
              </>
            )}
          </section>
        ) : tab === 'edit' ? (
          <section className="flex flex-col gap-3">
            {!editFile ? (
              <DropZone multiple={false} compact={false} onFiles={setEdit} />
            ) : (
              <>
                {row(
                  editFile,
                  <IconBtn
                    label="Ganti file"
                    onClick={() => {
                      if (editCount && !confirm('Perubahan yang belum disimpan akan hilang. Ganti file?')) return
                      setEditFile(null)
                      setEdits({})
                    }}
                  >
                    {Icon.x}
                  </IconBtn>,
                )}
                <EditPdf key={editFile.id} bytes={editFile.bytes} pages={editFile.pages} edits={edits} setEdits={setEdits} />
              </>
            )}
          </section>
        ) : (
          <section className="flex flex-col gap-3">
            {!splitFile ? (
              <DropZone multiple={false} compact={false} onFiles={setSplit} />
            ) : (
              <>
                {row(
                  splitFile,
                  <IconBtn label="Ganti file" onClick={() => setSplitFile(null)}>
                    {Icon.x}
                  </IconBtn>,
                )}
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ['extract', 'Ambil halaman'],
                      ['ranges', 'Per rentang'],
                      ['each', 'Tiap halaman'],
                    ] as const
                  ).map(([v, label]) => (
                    <label
                      key={v}
                      className={`flex cursor-pointer items-center justify-center rounded-xl border px-2 py-2.5 text-center text-[13px] font-semibold transition max-sm:text-xs ${
                        splitMode === v
                          ? 'border-b2 bg-soft text-b2'
                          : 'border-line bg-white text-muted hover:border-[#cfccc2]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="mode"
                        className="sr-only"
                        checked={splitMode === v}
                        onChange={() => setSplitMode(v)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                <SplitPreview
                  key={splitFile.id}
                  bytes={splitFile.bytes}
                  pages={splitFile.pages}
                  mode={splitMode}
                  extractStr={extractStr}
                  setExtractStr={setExtractStr}
                  rangeStr={rangeStr}
                  setRangeStr={setRangeStr}
                />
              </>
            )}
          </section>
        )}

        {(tab === 'merge' || tab === 'split') && (
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="Ukuran kertas"
            value={size}
            onChange={setSize}
            options={PAPER_SIZES.map((s) => ({ value: s, label: s === 'original' ? 'Asli' : s }))}
          />
          <Select
            label="Orientasi"
            value={orientation}
            onChange={setOrientation}
            options={[
              { value: 'original', label: 'Asli' },
              { value: 'portrait', label: 'Portrait' },
              { value: 'landscape', label: 'Landscape' },
            ]}
          />
        </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
            {error}
          </p>
        )}

        {tab === 'merge' ? (
          <button className={primary} disabled={busy || items.length < 2} onClick={doMerge}>
            {busy
              ? 'Menggabungkan…'
              : items.length < 2
                ? 'Gabungkan'
                : `Gabungkan ${items.length} file (${totalPages} hal)`}
          </button>
        ) : tab === 'sign' ? (
          <button className={primary} disabled={busy || !placements.length} onClick={doSign}>
            {busy
              ? 'Menyimpan…'
              : placements.length
                ? `Simpan PDF (${placements.length} tanda tangan)`
                : 'Simpan PDF'}
          </button>
        ) : tab === 'edit' ? (
          <button className={primary} disabled={busy || !editCount} onClick={doEdit}>
            {busy ? 'Menyimpan…' : editCount ? `Simpan PDF (${editCount} perubahan)` : 'Simpan PDF'}
          </button>
        ) : (
          <button className={primary} disabled={busy || !splitReady} onClick={doSplit}>
            {busy ? 'Memisahkan…' : 'Pisahkan'}
          </button>
        )}

        <p className="flex items-center justify-center gap-1.5 text-xs text-muted">
          <span className="text-b2">{Icon.lock}</span>
          File diproses di perangkatmu, tidak di-upload ke mana pun.
        </p>
      </main>
      </div>

      <footer className="mt-auto flex flex-col items-center gap-2 pt-6 text-center text-xs text-muted sm:gap-3 sm:pt-10 sm:text-[13px]">
        <p className="max-w-2xl rounded-xl border border-line bg-white/60 px-3 py-2 text-[11px] leading-snug sm:px-4 sm:py-3 sm:text-xs sm:leading-relaxed">
          <b className="text-ink">Disclaimer:</b> PDF Studio hanyalah alat bantu untuk menggabung, memisah, dan
          mengedit file PDF. Seluruh isi dan penggunaan dokumen sepenuhnya menjadi tanggung jawab pengguna. Kami tidak
          bertanggung jawab atas manipulasi, pemalsuan, atau penyalahgunaan data dalam bentuk apa pun, dan tidak
          terlibat dalam akibat hukum yang timbul darinya. Fitur tanda tangan hanya menempelkan gambar, bukan tanda
          tangan elektronik tersertifikasi.
        </p>
        <p>
          © {new Date().getFullYear()} PDF Studio, dibuat oleh{' '}
          <a href={STUDIO_URL} target="_blank" rel="noopener" className="font-bold text-b2 hover:underline">
            aitostudio
          </a>
        </p>
      </footer>
    </div>
  )
}
