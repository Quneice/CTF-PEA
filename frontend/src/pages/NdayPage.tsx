import { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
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
  const pocError = useNdayStore((s) => s.pocError);
  const validation = useNdayStore((s) => s.validation);
  const generation = useNdayStore((s) => s.generation);
  const generationError = useNdayStore((s) => s.generationError);
  const generating = useNdayStore((s) => s.generating);
  const loadPocs = useNdayStore((s) => s.loadPocs);
  const openPoc = useNdayStore((s) => s.openPoc);
  const closePoc = useNdayStore((s) => s.closePoc);
  const savePoc = useNdayStore((s) => s.savePoc);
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
  const [picking, setPicking] = useState(false);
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
    void loadPocs();
  }, [tab, loadPocs]);

  useEffect(() => {
    if (!generation || (generation.status !== 'queued' && generation.status !== 'running')) return;
    void loadGeneration(generation.id);
    const timer = window.setInterval(() => void loadGeneration(generation.id), 1000);
    return () => window.clearInterval(timer);
  }, [generation?.id, generation?.status, loadGeneration]);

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

  const handleSaveRoot = async () => {
    await saveRoot(root);
  };

  const canPick = typeof window !== 'undefined' && Boolean(window.go?.main?.App?.SelectDirectory);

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
    void loadPocs();
    void openPoc(pocId);
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-base font-semibold text-slate-800 dark:text-slate-100">
            <BookOpen className="h-4 w-4" />
            Nday 漏洞库
          </h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">
            本地复现案例与 nuclei 模板索引；只读原库，不复制图片/源码
          </p>
        </div>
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
      </div>

      <div
        role="note"
        className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"
      >
        <span className="font-medium">授权提醒：</span>
        库内 payload 仅供授权目标复现参考；AI 生成的 POC 运行前必须通过任务 scope 与审批。
      </div>

      {statusError && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {statusError}
        </div>
      )}

      <NdaySettingsCard
        status={status}
        root={root}
        canPick={canPick}
        picking={picking}
        onRootChange={setRoot}
        onPickRoot={() => void handlePickRoot()}
        onSave={() => void handleSaveRoot()}
        onReindex={() => void reindex()}
        saving={savingRoot}
      />

      {tab === 'docs' ? (
        <div className="grid items-start gap-4 lg:grid-cols-[21rem_minmax(0,1fr)]">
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
        <PocLibraryPanel
          pocs={pocs}
          loading={pocsLoading}
          error={pocsError}
          selected={poc}
          pocLoading={pocLoading}
          saving={pocSaving}
          validation={validation}
          pocError={pocError}
          runs={runs}
          runsLoading={runsLoading}
          running={running}
          runResult={runResult}
          runsError={runsError}
          onReload={() => void loadPocs()}
          onOpen={(id) => void openPoc(id)}
          onSave={(id, patch) => void savePoc(id, patch)}
          onValidate={(id) => void validatePoc(id)}
          onRun={(id, body) => void runPoc(id, body)}
          onClose={closePoc}
        />
      )}
    </div>
  );
}
