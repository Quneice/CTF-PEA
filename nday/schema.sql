-- nday.db: 本地 Nday 知识库索引与 POC 库。独立于主库；只读原库，不复制图片/源码。

CREATE TABLE IF NOT EXISTS docs (
    id            INTEGER PRIMARY KEY,
    source        TEXT NOT NULL CHECK (source IN ('writeup','template')),
    category      TEXT NOT NULL DEFAULT '',
    category_code TEXT NOT NULL DEFAULT '',
    vendor        TEXT NOT NULL DEFAULT '',
    vendor_code   TEXT NOT NULL DEFAULT '',
    title         TEXT NOT NULL DEFAULT '',
    cve           TEXT NOT NULL DEFAULT '',
    tags          TEXT NOT NULL DEFAULT '',
    rel_path      TEXT NOT NULL UNIQUE,
    size          INTEGER NOT NULL DEFAULT 0,
    mtime         INTEGER NOT NULL DEFAULT 0,
    body          TEXT NOT NULL DEFAULT '',
    excerpt       TEXT NOT NULL DEFAULT '',
    related_files TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_nday_docs_category ON docs(category);
CREATE INDEX IF NOT EXISTS idx_nday_docs_vendor   ON docs(vendor);
CREATE INDEX IF NOT EXISTS idx_nday_docs_cve      ON docs(cve);
CREATE INDEX IF NOT EXISTS idx_nday_docs_mtime    ON docs(mtime DESC);

-- trigram 支持中文子串；1-2 字查询由 search.go 回退 LIKE。
CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
    title, vendor, category, cve, tags, body,
    content='docs', content_rowid='id',
    tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
    INSERT INTO docs_fts(rowid,title,vendor,category,cve,tags,body)
    VALUES (new.id,new.title,new.vendor,new.category,new.cve,new.tags,new.body);
END;
CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
    INSERT INTO docs_fts(docs_fts,rowid,title,vendor,category,cve,tags,body)
    VALUES ('delete',old.id,old.title,old.vendor,old.category,old.cve,old.tags,old.body);
END;
CREATE TRIGGER IF NOT EXISTS docs_au AFTER UPDATE ON docs BEGIN
    INSERT INTO docs_fts(docs_fts,rowid,title,vendor,category,cve,tags,body)
    VALUES ('delete',old.id,old.title,old.vendor,old.category,old.cve,old.tags,old.body);
    INSERT INTO docs_fts(rowid,title,vendor,category,cve,tags,body)
    VALUES (new.id,new.title,new.vendor,new.category,new.cve,new.tags,new.body);
END;

CREATE TABLE IF NOT EXISTS pocs (
    id         INTEGER PRIMARY KEY,
    doc_id     INTEGER REFERENCES docs(id) ON DELETE SET NULL,
    name       TEXT NOT NULL,
    language   TEXT NOT NULL DEFAULT 'python',
    code_path  TEXT NOT NULL,
    code_hash  TEXT NOT NULL,
    status     TEXT NOT NULL CHECK (status IN ('draft','ready','disabled','invalid')),
    validation TEXT NOT NULL DEFAULT '{}',
    source     TEXT NOT NULL DEFAULT 'ai',
    cve        TEXT NOT NULL DEFAULT '',
    product    TEXT NOT NULL DEFAULT '',
    category      TEXT NOT NULL DEFAULT '',
    category_code TEXT NOT NULL DEFAULT '',
    vendor        TEXT NOT NULL DEFAULT '',
    vendor_code   TEXT NOT NULL DEFAULT '',
    nd_code       TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_run_at TIMESTAMP,
    run_count  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_nday_pocs_doc    ON pocs(doc_id);
CREATE INDEX IF NOT EXISTS idx_nday_pocs_status ON pocs(status, id DESC);
CREATE INDEX IF NOT EXISTS idx_nday_pocs_cve    ON pocs(cve);

CREATE TABLE IF NOT EXISTS poc_runs (
    id           INTEGER PRIMARY KEY,
    poc_id       INTEGER NOT NULL REFERENCES pocs(id) ON DELETE CASCADE,
    task_id      INTEGER,
    target       TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('running','ok','vulnerable','not_vulnerable','error','timeout','denied')),
    exit_code    INTEGER,
    stdout       TEXT NOT NULL DEFAULT '',
    stderr       TEXT NOT NULL DEFAULT '',
    evidence     TEXT NOT NULL DEFAULT '',
    traffic_hint TEXT NOT NULL DEFAULT '',
    started_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at  TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_nday_runs_poc  ON poc_runs(poc_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_nday_runs_task ON poc_runs(task_id, id DESC);

CREATE TABLE IF NOT EXISTS generations (
    id          INTEGER PRIMARY KEY,
    doc_id      INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
    status      TEXT NOT NULL CHECK (status IN ('queued','running','eligible','ineligible','invalid','failed')),
    missing     TEXT NOT NULL DEFAULT '[]',
    reason      TEXT NOT NULL DEFAULT '',
    poc_id      INTEGER REFERENCES pocs(id) ON DELETE SET NULL,
    nuclei_poc_id INTEGER,
    error       TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_nday_generations_doc ON generations(doc_id, id DESC);

CREATE TABLE IF NOT EXISTS nday_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
