import { useEffect, useMemo, useRef, useState } from "react";
import { FileUp, Search, Trash2 } from "lucide-react";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import ResizableTable from "@/components/common/ResizableTable";
import Drawer from "@/components/common/Drawer";
import Select from "@/components/common/Select";
import Tabs from "@/components/common/Tabs";
import { useToastStore } from "@/stores/useToastStore";
import { useAssetsStore } from "@/stores/useAssetsStore";
import { IMPORT_ENGINES, useAssetImportStore } from "@/stores/useAssetImportStore";

// 资产导入抽屉(设计 §11;2026-12-04 起支持指定公司与文件导入 10 万条):
// 引擎查询 / 文件导入 / 导入历史三 tab;顶部公司下拉(不指定=自动归属);
// 预览表分页渲染(10 万级记录不能一次进 DOM);导入分块上传带进度。
// 勾选用 engine:<i> 序号 id;导入与回滚结果走 toast。

const PREVIEW_PAGE_SIZE = 50;

interface PreviewTableProps {
  onToggle: (id: string) => void;
  selected: string[];
  /** 数据池按来源 tab 严格区分,两池共存时不串台(终审 Important#4) */
  sourceTab: "engine" | "file";
}

function PreviewTable({ onToggle, selected, sourceTab }: PreviewTableProps) {
  const records = useAssetImportStore((s) => (sourceTab === "file" ? s.parsedRecords : s.records));
  const [page, setPage] = useState(0);
  // 数据池更换(新查询/新解析)回到第一页
  useEffect(() => {
    setPage(0);
  }, [records]);
  // 勾选成员判定用 Set(10 万级池:数组 includes 对每个渲染行都是 O(n))
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  if (records.length === 0) return null;
  const pages = Math.max(1, Math.ceil(records.length / PREVIEW_PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const start = safePage * PREVIEW_PAGE_SIZE;
  const visible = records.slice(start, start + PREVIEW_PAGE_SIZE);
  return (
    <div>
      <div className="max-h-80 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
      <ResizableTable
        tableId="import-assets-preview"
        className="w-full border-collapse text-left text-xs"
      >
        <thead className="sticky top-0 bg-slate-50 text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
          <tr className="border-b border-slate-200 dark:border-slate-800">
            <th className="w-8 px-2 py-1.5">
              <input
                type="checkbox"
                aria-label="全选本页"
                checked={selected.length === records.length && records.length > 0}
                onChange={() => {
                  const st = useAssetImportStore.getState();
                  if (selected.length === records.length) st.clearSelection();
                  else st.selectAll(sourceTab);
                }}
              />
            </th>
            <th className="px-2 py-1.5 font-medium">Host / URL</th>
            <th className="px-2 py-1.5 font-medium">端口</th>
            <th className="px-2 py-1.5 font-medium">协议</th>
            <th className="px-2 py-1.5 font-medium">标题</th>
            <th className="px-2 py-1.5 font-medium">国家</th>
            <th className="px-2 py-1.5 font-medium">库内</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((r, i) => {
            const id = `engine:${start + i}`;
            const host = r.url || r.domain || r.ip || "—";
            return (
              <tr key={id} className="border-b border-slate-100 last:border-b-0 dark:border-slate-800">
                <td className="px-2 py-1.5">
                  <input type="checkbox" aria-label={`选择记录 ${host}`} checked={selectedSet.has(id)} onChange={() => onToggle(id)} />
                </td>
                <td className="[overflow-wrap:anywhere] px-2 py-1.5 font-mono" title={host}>{host}</td>
                <td className="px-2 py-1.5 font-mono tabular-nums">{r.port || "—"}</td>
                <td className="px-2 py-1.5">{r.protocol || "—"}</td>
                <td className="[overflow-wrap:anywhere] px-2 py-1.5" title={r.title}>{r.title || "—"}</td>
                <td className="px-2 py-1.5">{r.country || "—"}</td>
                <td className="px-2 py-1.5">
                  {r.preexisting ? (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">库内已存在</span>
                  ) : (
                    <span className="text-slate-400 dark:text-slate-600">—</span>
                  )}
                </td>
              </tr>
            );
          })}
      </tbody>
      </ResizableTable>
      </div>
      {/* 分页:10 万级预览不整表进 DOM;分页条在滚动区外,不必滚到底才够得着 */}
      <div className="flex items-center justify-between px-1 pt-1 text-xs text-slate-500 dark:text-slate-400">
        <span>共 {records.length} 条 · 第 {safePage + 1}/{pages} 页</span>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="上一页"
            className="rounded border border-slate-300 px-2 py-0.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={safePage === 0}
            onClick={() => setPage(safePage - 1)}
          >
            上一页
          </button>
          <button
            type="button"
            aria-label="下一页"
            className="rounded border border-slate-300 px-2 py-0.5 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            disabled={safePage >= pages - 1}
            onClick={() => setPage(safePage + 1)}
          >
            下一页
          </button>
        </div>
      </div>
    </div>
  );
}


interface Props {
  open: boolean;
  onClose: () => void;
}

export default function ImportAssetsDrawer({ open, onClose }: Props) {
  const push = useToastStore((s) => s.push);
  const st = useAssetImportStore();
  const companies = useAssetsStore((s) => s.companies);
  const [tab, setTab] = useState("engine");
  const [rollbackTarget, setRollbackTarget] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastFileRef = useRef<File | null>(null);

  // 打开时拉取批次历史与公司列表(历史 tab 首次进入也拉)
  useEffect(() => {
    if (open) {
      void useAssetImportStore.getState().loadBatches();
      void useAssetsStore.getState().loadCompanies();
    }
  }, [open]);

  const handleSearch = () => {
    void useAssetImportStore.getState().search();
  };

  const handleImport = (sourceTab: "engine" | "file") => {
    void useAssetImportStore.getState().importSelected(sourceTab).then((summary) => {
      if (summary) {
        push(`导入完成:新建 ${summary.imported},更新 ${summary.updated},失败 ${summary.failed}`, summary.failed > 0 ? "error" : "success");
      } else if (useAssetImportStore.getState().importError) {
        push(useAssetImportStore.getState().importError ?? "导入失败", "error");
      }
    });
  };

  const handleRollback = () => {
    const key = rollbackTarget;
    setRollbackTarget(null);
    if (!key) return;
    void useAssetImportStore.getState().rollback(key).then((res) => {
      if (res) push(`已回滚 ${res.deleted} 项资产(保留 ${res.skipped} 项被触碰资产)`, "success");
      else push(useAssetImportStore.getState().importError ?? "回滚失败", "error");
    });
  };

  const engineMeta = IMPORT_ENGINES.find((e) => e.value === st.engine);
  const importCount = st.selectedIds.length;

  return (
    <Drawer open={open} onClose={onClose} title="导入资产" width="52rem">
      <div data-testid="import-assets-drawer" className="flex h-full flex-col gap-3">
        {/* 指定目标公司(两个导入 tab 共用;不指定 = 按范围规则自动归属) */}
        <div className="flex items-center gap-2">
          <span className="text-sm text-slate-600 dark:text-slate-300">导入到公司</span>
          <select
            aria-label="导入到公司"
            className="min-w-[14rem] rounded-md border border-slate-300 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            value={st.companyId ?? ""}
            onChange={(e) => useAssetImportStore.getState().setCompanyId(e.target.value === "" ? null : Number(e.target.value))}
          >
            <option value="">不指定(自动归属)</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <Tabs
          tabs={[
            { key: "engine", label: "引擎导入" },
            { key: "file", label: "文件导入" },
            { key: "history", label: "导入历史" },
          ]}
          active={tab}
          onChange={setTab}
        />

        {tab === "engine" && (
          <div className="flex min-h-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-40">
                <Select
                  value={st.engine}
                  onChange={(v) => useAssetImportStore.getState().setEngine(v)}
                  options={IMPORT_ENGINES.map((e) => ({ value: e.value, label: e.label }))}
                />
              </div>
              <input
                className="min-w-[14rem] flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                placeholder="简单模式:输入域名或 IP(留空则用下方语法)"
                aria-label="简单模式目标"
                value={st.simpleTarget}
                onChange={(e) => useAssetImportStore.getState().setSimpleTarget(e.target.value)}
              />
              <input
                className="min-w-[16rem] flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                placeholder='语法模式:domain="example.io"(平台语法直输)'
                aria-label="平台查询语法"
                value={st.query}
                onChange={(e) => useAssetImportStore.getState().setQuery(e.target.value)}
              />
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 text-sm text-white hover:bg-sky-500 disabled:opacity-50"
                disabled={st.searching || (!st.simpleTarget && !st.query)}
                onClick={handleSearch}
              >
                <Search className={`h-3.5 w-3.5 ${st.searching ? "animate-pulse" : ""}`} />
                {st.searching ? "查询中…" : "查询"}
              </button>
            </div>
            {st.simpleTarget === "" && st.query === "" && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                简单模式输入域名/IP 自动生成平台查询;高级语法参考{" "}
                <a className="text-sky-600 underline" href={engineMeta?.syntaxUrl} target="_blank" rel="noreferrer">
                  {engineMeta?.label} 语法文档
                </a>
                。凭据在设置页「网络空间搜索引擎」配置。
              </p>
            )}
            {st.searchError && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
                {st.searchError}
              </p>
            )}
            {st.truncated && (
              <p className="text-xs text-amber-600 dark:text-amber-400">结果超出预览上限,仅展示前 10 万条(共 {st.total} 条命中),可缩小查询范围。</p>
            )}
            <PreviewTable onToggle={(id) => useAssetImportStore.getState().toggleSelect(id)} selected={st.selectedIds} sourceTab="engine" />
            {st.records.length > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500 dark:text-slate-400">命中 {st.total} 条 · 已勾选 {importCount} 条</span>
                <button
                  type="button"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
                  disabled={importCount === 0 || st.importing}
                  onClick={() => handleImport("engine")}
                >
                  {st.importing && st.importProgress ? `导入中 ${st.importProgress.done}/${st.importProgress.total}` : `导入 ${importCount} 条`}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === "file" && (
          <div className="flex min-h-0 flex-col gap-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              支持 FOFA/Hunter/Quake/Shodan 平台导出的 xlsx / csv / json 文件(自动识别格式,识别失败可手选)。
            </p>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-6 text-sm text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800/60">
              <FileUp className="h-4 w-4" />
              选择文件
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                aria-label="选择文件"
                accept=".xlsx,.csv,.json"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    lastFileRef.current = f;
                    void useAssetImportStore.getState().parse(f);
                  }
                }}
              />
            </label>
            {st.parseError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
                <p role="alert">{st.parseError}</p>
                {/* 手选格式兜底(设计 §7.5):自动识别失败时用户指定引擎/容器后重试 */}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <select aria-label="手选引擎" className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900" defaultValue="">
                    <option value="">手选引擎…</option>
                    <option value="fofa">FOFA</option>
                    <option value="hunter">Hunter 鹰图</option>
                    <option value="quake">360 Quake</option>
                    <option value="shodan">Shodan</option>
                  </select>
                  <select aria-label="手选容器" className="rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900" defaultValue="">
                    <option value="">手选容器…</option>
                    <option value="csv">CSV</option>
                    <option value="xlsx">XLSX</option>
                    <option value="json">JSON</option>
                  </select>
                  <button
                    type="button"
                    className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    disabled={st.parsing}
                    onClick={() => {
                      const container = document.querySelector<HTMLSelectElement>('select[aria-label="手选引擎"]');
                      const fmt = document.querySelector<HTMLSelectElement>('select[aria-label="手选容器"]');
                      const engineVal = container?.value ?? "";
                      const fmtVal = fmt?.value ?? "";
                      void useAssetImportStore.getState().parse(lastFileRef.current!, {
                        engine_format: engineVal || undefined,
                        container: fmtVal || undefined,
                      });
                    }}
                  >
                    重试解析
                  </button>
                </div>
              </div>
            )}
            {st.truncated && st.parsedRecords.length > 0 && (
              <p className="text-xs text-amber-600 dark:text-amber-400">解析结果超出上限,仅保留前 10 万条(已截断)。</p>
            )}
            {st.detectedFormat && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                已识别格式:{st.detectedFormat.engine} · {st.detectedFormat.container}(共 {st.parsedRecords.length} 条)
              </p>
            )}
            <PreviewTable onToggle={(id) => useAssetImportStore.getState().toggleSelect(id)} selected={st.selectedIds} sourceTab="file" />
            {st.parsedRecords.length > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-slate-500 dark:text-slate-400">已勾选 {importCount} 条</span>
                <button
                  type="button"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
                  disabled={importCount === 0 || st.importing}
                  onClick={() => handleImport("file")}
                >
                  {st.importing && st.importProgress ? `导入中 ${st.importProgress.done}/${st.importProgress.total}` : `导入 ${importCount} 条`}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === "history" && (
          <div className="flex min-h-0 flex-col gap-3">
            {st.batches.length === 0 && !st.batchesLoading && (
              <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-600">还没有导入批次</p>
            )}
            <div className="flex flex-col gap-2 overflow-auto">
              {st.batches.map((b) => (
                <div key={b.batchKey} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-slate-700 dark:text-slate-200">{b.name}</p>
                    <p className="text-xs text-slate-400 dark:text-slate-500">
                      {b.createdAt} · 新建 {b.imported} · 更新 {b.updated}
                      {b.failed > 0 ? ` · 失败 ${b.failed}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:hover:bg-red-950/40"
                    disabled={st.rollbackBusyKey === b.batchKey}
                    onClick={() => setRollbackTarget(b.batchKey)}
                  >
                    <Trash2 className="h-3 w-3" />
                    回滚
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <ConfirmDialog
          open={rollbackTarget !== null}
          title="回滚导入批次"
          danger
          message="将删除该批次导入且之后未被任务认领、未被人工标注的资产;被触碰过的资产会保留。此操作不可恢复。"
          onConfirm={handleRollback}
          onCancel={() => setRollbackTarget(null)}
        />
      </div>
    </Drawer>
  );
}
