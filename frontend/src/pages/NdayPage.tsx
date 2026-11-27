import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import NdayDocDrawer from '@/components/nday/NdayDocDrawer';
import NdaySearchPanel from '@/components/nday/NdaySearchPanel';
import NdaySettingsCard from '@/components/nday/NdaySettingsCard';
import { useNdayStore } from '@/stores/useNdayStore';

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

  const doc = useNdayStore((s) => s.doc);
  const docLoading = useNdayStore((s) => s.docLoading);
  const docError = useNdayStore((s) => s.docError);
  const loadDoc = useNdayStore((s) => s.loadDoc);
  const closeDoc = useNdayStore((s) => s.closeDoc);

  const [root, setRoot] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [vendor, setVendor] = useState('');
  const [source, setSource] = useState('');

  useEffect(() => {
    void loadStatus();
    void search({ page: 1 });
  }, [loadStatus, search]);

  useEffect(() => {
    if (status?.root != null) setRoot(status.root);
  }, [status?.root]);

  useEffect(() => {
    if (!status?.build.running) return;
    const timer = window.setInterval(() => void loadStatus(), 1000);
    return () => window.clearInterval(timer);
  }, [status?.build.running, loadStatus]);

  const submitSearch = (patch?: { page?: number }) => {
    void search({
      q: query,
      category,
      vendor,
      source,
      page: patch?.page ?? 1,
    });
  };

  const handleSaveRoot = async () => {
    if (await saveRoot(root)) {
      await search({ page: 1 });
    }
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
        onRootChange={setRoot}
        onSave={() => void handleSaveRoot()}
        onReindex={() => void reindex()}
        saving={savingRoot}
      />

      <NdaySearchPanel
        query={query}
        onQueryChange={setQuery}
        onSearch={() => submitSearch()}
        category={category}
        vendor={vendor}
        source={source}
        onCategoryChange={setCategory}
        onVendorChange={setVendor}
        onSourceChange={setSource}
        results={results}
        total={total}
        page={params.page}
        pageSize={params.page_size}
        onPage={(page) => submitSearch({ page })}
        onOpen={(id) => void loadDoc(id)}
        loading={searchLoading}
        error={searchError}
      />

      <NdayDocDrawer
        doc={doc}
        open={Boolean(doc) || docLoading || Boolean(docError)}
        loading={docLoading}
        error={docError}
        onClose={closeDoc}
      />
    </div>
  );
}
