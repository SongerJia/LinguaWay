import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash } from "@phosphor-icons/react";
import { Button } from "@/components/ui";
import { invalidateBookCache } from "@/lib/dict";
import { getActiveLang } from "@/lib/lang";
import {
  deleteCustomBook, invalidateCustomEntries, readCustomBook, writeCustomBook,
  type CustomBook, type CustomBookEntry,
} from "@/lib/customBooks";

const inp = "w-full rounded-[9px] border border-[var(--line)] bg-white px-3 py-2 text-[14px] outline-none focus:border-[var(--blue)]";
const lbl = "block text-[12px] font-medium text-[var(--ink-500)] mb-1";

const emptyEntry = (w = ""): CustomBookEntry => ({ w, t: "", ex: [], syn: [], ant: [] });

/** 自定义词书编辑器：新增 / 修改 / 删除词条，支持例句、语法、近义词、反义词、备注 */
export function CustomBookEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const [book, setBook] = useState<CustomBook | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const initial = useRef<string | null>(null);

  useEffect(() => {
    void readCustomBook(id).then((b) => { initial.current = JSON.stringify(b); setBook(b); }, (e) => setErr((e as Error).message));
  }, [id]);

  const close = () => {
    if (book && initial.current !== null && JSON.stringify(book) !== initial.current && !confirm("有未保存的修改，确定放弃并关闭？")) return;
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const filtered = useMemo(() => {
    const list = book?.entries ?? [];
    const q = query.trim().toLowerCase();
    return list.map((e, i) => ({ e, i })).filter(({ e }) => !q || e.w.toLowerCase().includes(q) || e.t.toLowerCase().includes(q));
  }, [book, query]);

  const cur = selected !== null ? book?.entries[selected] : undefined;
  const patchCur = (p: Partial<CustomBookEntry>) => {
    if (selected === null || !book) return;
    const next = [...book.entries];
    next[selected] = { ...next[selected], ...p };
    setBook({ ...book, entries: next });
  };

  const save = async () => {
    if (!book) return;
    setSaving(true);
    setErr(null);
    try {
      const clean: CustomBook = {
        ...book,
        language: book.language || getActiveLang(),
        entries: book.entries
          .map((e) => ({ ...e, w: e.w.trim(), t: e.t.trim() }))
          .filter((e) => e.w),
      };
      await writeCustomBook(clean);
      initial.current = JSON.stringify(clean);
      invalidateCustomEntries();
      invalidateBookCache();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!confirm(`删除自定义词书「${book?.name ?? id}」？不会动生词本与学习记录。`)) return;
    try {
      await deleteCustomBook(id);
      invalidateCustomEntries();
      invalidateBookCache();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (!book) return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"><div className="card p-6 text-[14px]">{err ?? "正在读取词书…"}</div></div>;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="编辑自定义词书">
      <div className="card flex max-h-[90vh] w-full max-w-[980px] flex-col overflow-hidden p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
          <div>
            <h2 className="text-[18px] font-semibold">编辑自定义词书 · {book.name}</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--ink-500)]">共 {book.entries.length} 条 · 同名词条优先于内置词典；可补例句、语法、近义词等</p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="danger" onClick={() => void remove()}>删除整本</Button>
            <Button size="sm" variant="ghost" onClick={close}>取消</Button>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void save()}>{saving ? "保存中…" : "保存"}</Button>
          </div>
        </div>
        <div className="grid min-h-0 flex-1 gap-4 overflow-hidden pt-4 md:grid-cols-[260px_minmax(0,1fr)]">
          <div className="flex min-h-0 flex-col gap-2">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索词条…" className={inp} />
            <button type="button" className="flex items-center justify-center gap-1 rounded-[9px] border border-dashed border-[var(--line)] py-2 text-[13px] text-[var(--blue)] hover:bg-[var(--blue-tint)]" onClick={() => {
              const e = emptyEntry();
              setBook({ ...book, entries: [...book.entries, e] });
              setSelected(book.entries.length);
            }}>
              <Plus className="size-4" /> 新增词条
            </button>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-[9px] border border-[var(--line)] bg-[var(--paper-50)]">
              {filtered.map(({ e, i }) => (
                <button key={i} type="button" onClick={() => setSelected(i)} className={`flex w-full items-baseline justify-between gap-2 border-b border-[var(--line-soft)] px-3 py-2 text-left text-[14px] ${selected === i ? "bg-[var(--blue-tint)]" : "hover:bg-white"}`}>
                  <span className="serif font-semibold">{e.w || "（未填词形）"}</span>
                  <span className="min-w-0 truncate text-[12px] text-[var(--ink-500)]">{e.k || e.t}</span>
                </button>
              ))}
              {!filtered.length && <p className="py-6 text-center text-[13px] text-[var(--ink-500)]">没有词条</p>}
            </div>
          </div>
          {cur && selected !== null ? (
            <div className="space-y-3 overflow-y-auto pr-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold">词条 · {cur.w || "新词"}</h3>
                <button type="button" className="text-[12.5px] text-[var(--red)] hover:underline" onClick={() => {
                  if (!book) return;
                  const next = book.entries.filter((_, i) => i !== selected);
                  setBook({ ...book, entries: next });
                  setSelected(null);
                }}><Trash className="mr-1 inline size-3.5" />移除这条</button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div><label className={lbl}>词形 / 词头（必填）</label><input className={inp} value={cur.w} onChange={(e) => patchCur({ w: e.target.value })} /></div>
                <div><label className={lbl}>读音 / 音标</label><input className={inp} value={cur.p ?? ""} onChange={(e) => patchCur({ p: e.target.value })} /></div>
              </div>
              <div><label className={lbl}>核心释义（可一行一条）</label><textarea className={inp} rows={2} value={cur.k ?? ""} onChange={(e) => patchCur({ k: e.target.value })} /></div>
              <div><label className={lbl}>完整释义（可一行一条）</label><textarea className={inp} rows={3} value={cur.t} onChange={(e) => patchCur({ t: e.target.value })} /></div>
              <div><label className={lbl}>语法 / 用法说明</label><textarea className={inp} rows={2} value={cur.gram ?? ""} onChange={(e) => patchCur({ gram: e.target.value })} /></div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div><label className={lbl}>近义词（顿号/分号分隔）</label><input className={inp} value={(cur.syn ?? []).join("、")} onChange={(e) => patchCur({ syn: e.target.value.split(/[;；、,，]/).map((x) => x.trim()).filter(Boolean) })} /></div>
                <div><label className={lbl}>反义词（顿号/分号分隔）</label><input className={inp} value={(cur.ant ?? []).join("、")} onChange={(e) => patchCur({ ant: e.target.value.split(/[;；、,，]/).map((x) => x.trim()).filter(Boolean) })} /></div>
              </div>
              <div><label className={lbl}>例句（每行一条，原文 | 中文译文）</label><textarea className={inp} rows={3} value={(cur.ex ?? []).map((x) => x.zh ? `${x.s} | ${x.zh}` : x.s).join("\n")} onChange={(e) => patchCur({ ex: e.target.value.split("\n").map((l) => { const [s, zh] = l.split("|"); return { s: s.trim(), zh: zh?.trim() || undefined }; }).filter((x) => x.s) })} /></div>
              <div><label className={lbl}>个人备注</label><textarea className={inp} rows={2} value={cur.note ?? ""} onChange={(e) => patchCur({ note: e.target.value })} /></div>
            </div>
          ) : (
            <div className="flex items-center justify-center text-[13px] text-[var(--ink-500)]">从左侧选一条词，或点「新增词条」</div>
          )}
        </div>
        {err && <p className="mt-2 text-[12.5px] text-[var(--red)]">{err}</p>}
      </div>
    </div>
  );
}
