import { useEffect, useRef, useState } from 'react';
import NdayBrowseSidebar from '@/components/nday/NdayBrowseSidebar';
import NdayDocWorkspace from '@/components/nday/NdayDocWorkspace';
import NdaySettingsCard from '@/components/nday/NdaySettingsCard';
import PocLibraryPanel from '@/components/nday/PocLibraryPanel';
import { useNdayStore } from '@/stores/useNdayStore';

type Tab = 'docs' | 'pocs';

export default function NdayPage() {
  const status = useNdayStore((s) => s.status);
  const statusError = useNdayStore((s) => s.statusError);
  const loadStatus = useNdayStore((s) => s.loadStatus);
  const saveRoot = useNdayStore((s) => s.saveRoot);
  const saveSettings = useNdayStore((s) => s.saveSettings);
  const reindex = useNdayStore((s) => s.reindex);
  const savingRoot = useNdayStore((s) => s.savingRoot);

  const params = useNdayStore((s) => s.params);
  const results = useNdayStore((s) => s.results);
  const total = useNdayStore((s) => s.total);
  const searchLoading = useNdayStore((s) => s.searchLoading);
  const searchError = useNdayStore((s) => s.searchError);
  const search = useNdayStore((s) => s.search);
  const facets = useNdayStore((s) => s.facets);
  const facetsLoading = useNdayStore((s) => s.facetsLoading);
  const facetsError = useNdayStore((s) => s.facetsError);
  const loadFacets = useNdayStore((s) => s.loadFacets);
  const loadVendorDocs = useNdayStore((s) => s.loadVendorDocs);

  const doc = useNdayStore((s) => s.doc);
  const docLoading = useNdayStore((s) => s.docLoading);
  const docError = useNdayStore((s) => s.docError);
  const loadDoc = useNdayStore((s) => s.loadDoc);
  const closeDoc = useNdayStore((s) => s.closeDoc);

  const pocs = useNdayStore((s) => s.pocs);
  const pocsLoading = useNdayStore((s) => s.pocsLoading);
  const pocsError = useNdayStore((s) => s.pocsError);
  const poc = useNdayStore((s) => s.poc);
  const pocLoading = useNdayStore((s) => s.pocLoading);
  const pocSaving = useNdayStore((s) => s.pocSaving);
  const pocDeleting = useNdayStore((s) => s.pocDeleting);
  const pocError = useNdayStore((s) => s.pocError);
  const validation = useNdayStore((s) => s.validation);
  const generation = useNdayStore((s) => s.generation);
  const generationError = useNdayStore((s) => s.generationError);
  const generating = useNdayStore((s) => s.generating);
  const loadPocs = useNdayStore((s) => s.loadPocs);
  const exportPocs = useNdayStore((s) => s.exportPocs);
  const openPoc = useNdayStore((s) => s.openPoc);
  const closePoc = useNdayStore((s) => s.closePoc);
  const savePoc = useNdayStore((s) => s.savePoc);
  const deletePoc = useNdayStore((s) => s.deletePoc);
  const validatePoc = useNdayStore((s) => s.validatePoc);
  const generatePoc = useNdayStore((s) => s.generatePoc);
  const loadGeneration = useNdayStore((s) => s.loadGeneration);
  const clearGeneration = useNdayStore((s) => s.clearGeneration);
  const runs = useNdayStore((s) => s.runs);
  const runsLoading = useNdayStore((s) => s.runsLoading);
  const runsError = useNdayStore((s) => s.runsError);
  const running = useNdayStore((s) => s.running);
  const runResult = useNdayStore((s) => s.runResult);
  const runPoc = useNdayStore((s) => s.runPoc);

  const [tab, setTab] = useState<Tab>('docs');
  const [root, setRoot] = useState('');
  const [pocFilters, setPocFilters] = useState({ language: '', category: '', vendor: '' });
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [nucleiPath, setNucleiPath] = useState('');
  const [nucleiTouched, setNucleiTouched] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickingFile, setPickingFile] = useState(false);
  const defaultRootApplied = useRef(false);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // 索引构建完成（或根目录变化）后刷新分类树；构建中继续轮询状态。
  useEffect(() => {
    if (!status || status.build.running) return;
    void loadFacets();
  }, [status?.build.running, status?.docs, loadFacets]);

  useEffect(() => {
    if (status?.root != null) setRoot(status.root);
  }, [status?.root]);

  // 从未保存过根目录时，自动套用后端检测到的默认库并开始建索引；
  // 用户主动清空根目录后后端不再返回 default_root，不会被反复覆盖。
  useEffect(() => {
    if (defaultRootApplied.current || !status) return;
    if (status.root !== '' || !status.default_root) return;
    defaultRootApplied.current = true;
    setRoot(status.default_root);
    void saveRoot(status.default_root);
  }, [status, saveRoot]);

  useEffect(() => {
    if (!status?.build.running) return;
    const timer = window.setInterval(() => void loadStatus(), 1000);
    return () => window.clearInterval(timer);
  }, [status?.build.running, loadStatus]);

  useEffect(() => {
    if (tab !== 'pocs') return;
    void loadPocs(undefined, pocFilters);
  }, [tab, loadPocs, pocFilters.language, pocFilters.category, pocFilters.vendor]);

  useEffect(() => {
    if (!generation || (generation.status !== 'queued' && generation.status !== 'running')) return;
    void loadGeneration(generation.id);
    const timer = window.setInterval(() => void loadGeneration(generation.id), 1000);
    return () => window.clearInterval(timer);
  }, [generation?.id, generation?.status, loadGeneration]);

  // 生成进入终态后刷新文档的 POC 标记，并同步搜索结果里的“已生成”角标。
  useEffect(() => {
    if (!generation || !doc || generation.doc_id !== doc.id) return;
    if (generation.status === 'queued' || generation.status === 'running') return;
    void loadDoc(doc.id);
    if (params.q.trim() !== '') void search({ page: params.page });
  }, [generation?.id, generation?.status, doc?.id, params.q, params.page, loadDoc, search]);

  const submitSearch = (patch?: { page?: number }) => {
    void search({
      q: query,
      source,
      page: patch?.page ?? 1,
    });
  };

  const handleSourceChange = (value: string) => {
    setSource(value);
    if (query.trim()) void search({ q: query, source: value, page: 1 });
  };

  const handleSaveSettings = async () => {
    await saveSettings({ root, nuclei_path: nucleiPath });
  };

  useEffect(() => {
    if (!nucleiTouched && status) setNucleiPath(status.nuclei_path ?? '');
  }, [status, nucleiTouched]);

  const canPick = typeof window !== 'undefined' && Boolean(window.go?.main?.App?.SelectDirectory);
  const canPickFile = typeof window !== 'undefined' && Boolean(window.go?.main?.App?.SelectFile);

  const handlePickNuclei = async () => {
    const picker = window.go?.main?.App?.SelectFile;
    if (!picker) return;
    setPickingFile(true);
    try {
      const file = await picker('选择 nuclei 可执行文件', nucleiPath || '');
      if (!file) return;
      setNucleiPath(file);
      setNucleiTouched(true);
    } finally {
      setPickingFile(false);
    }
  };

  const handlePickRoot = async () => {
    const picker = window.go?.main?.App?.SelectDirectory;
    if (!picker) return;
    setPicking(true);
    try {
      const dir = await picker('选择 Nday 漏洞库根目录', root || status?.default_root || '');
      if (!dir) return;
      setRoot(dir);
      // 选择即生效：保存后立即后台建索引，无需再点一次「保存根目录」。
      await saveRoot(dir);
    } finally {
      setPicking(false);
    }
  };

  const openDoc = (id: number) => {
    clearGeneration();
    void loadDoc(id);
  };

  const openGeneratedPoc = (pocId: number) => {
    setTab('pocs');
    void loadPocs(undefined, pocFilters);
    void openPoc(pocId);
  };

  const handlePocFilterChange = (patch: Partial<{ language: string; category: string; vendor: string }>) => {
    const next = { ...pocFilters, ...patch };
    setPocFilters(next);
    void loadPocs(undefined, next);
  };

  const handleDeletePoc = async (id: number) => {
    if (!(await deletePoc(id))) return;
    await loadPocs(undefined, pocFilters);
    if (doc) void loadDoc(doc.id);
    if (params.q.trim() !== '') void search({ page: params.page });
  };

  const handleExport = async () => {
    const picker = window.go?.main?.App?.SelectDirectory;
    if (!picker) return;
    const dir = await picker('选择 POC 导出目录', '');
    if (!dir) return;
    setExporting(true);
    setExportMessage(null);
    try {
      const result = await exportPocs(dir);
      if (result) {
        const suffix = result.errors?.length ? `，${result.errors.length} 个失败` : '';
        setExportMessage(`已导出 ${result.exported} 个 POC${suffix}`);
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 ${tab === 'docs' ? 'bg-slate-800 text-white dark:bg-slate-700' : 'text-slate-600 dark:text-slate-300'}`}
            onClick={() => setTab('docs')}
          >
            文档
          </button>
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 ${tab === 'pocs' ? 'bg-slate-800 text-white dark:bg-slate-700' : 'text-slate-600 dark:text-slate-300'}`}
            onClick={() => setTab('pocs')}
          >
            POC 库
          </button>
        </div>
        <div
          role="note"
          className="min-w-0 flex-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] leading-4 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200 sm:text-right"
        >
          <span className="font-medium">授权提醒：</span>
          库内 payload 仅供授权目标复现参考；AI 生成的 POC 运行前必须通过任务 scope 与审批。
        </div>
      </div>

      {statusError && (
        <div className="shrink-0 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {statusError}
        </div>
      )}

      <NdaySettingsCard
        status={status}
        root={root}
        nucleiPath={nucleiPath}
        canPick={canPick}
        canPickFile={canPickFile}
        picking={picking}
        pickingFile={pickingFile}
        onRootChange={setRoot}
        onNucleiPathChange={(value) => {
          setNucleiPath(value);
          setNucleiTouched(true);
        }}
        onPickRoot={() => void handlePickRoot()}
        onPickNuclei={() => void handlePickNuclei()}
        onSave={() => void handleSaveSettings()}
        onReindex={() => void reindex()}
        saving={savingRoot}
      />

      {tab === 'docs' ? (
        <div className="grid min-h-0 flex-1 gap-2 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <NdayBrowseSidebar
            facets={facets}
            facetsLoading={facetsLoading}
            facetsError={facetsError}
            query={query}
            onQueryChange={setQuery}
            onSearch={() => submitSearch()}
            source={source}
            onSourceChange={handleSourceChange}
            results={results}
            total={total}
            page={params.page}
            pageSize={params.page_size}
            onPage={(page) => submitSearch({ page })}
            onOpen={openDoc}
            loading={searchLoading}
            error={searchError}
            selectedId={doc?.id}
            onLoadVendor={loadVendorDocs}
          />
          <NdayDocWorkspace
            doc={doc}
            loading={docLoading}
            error={docError}
            generation={generation}
            generationError={generationError}
            generating={generating}
            onGenerate={(docId) => void generatePoc(docId)}
            onOpenPoc={openGeneratedPoc}
            onClose={closeDoc}
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <PocLibraryPanel
            pocs={pocs}
            loading={pocsLoading}
            error={pocsError}
            selected={poc}
            pocLoading={pocLoading}
            saving={pocSaving}
            validation={validation}
            pocError={pocError}
            deleting={pocDeleting}
            runs={runs}
            runsLoading={runsLoading}
            running={running}
            runResult={runResult}
            runsError={runsError}
            filters={pocFilters}
            canExport={canPick}
            exporting={exporting}
            exportMessage={exportMessage}
            onFilterChange={handlePocFilterChange}
            onExport={() => void handleExport()}
            onReload={() => void loadPocs(undefined, pocFilters)}
            onOpen={(id) => void openPoc(id)}
            onSave={(id, patch) => void savePoc(id, patch)}
            onDelete={(id) => void handleDeletePoc(id)}
            onValidate={(id) => void validatePoc(id)}
            onRun={(id, body) => void runPoc(id, body)}
            onClose={closePoc}
          />
        </div>
      )}
    </div>
  );
}
