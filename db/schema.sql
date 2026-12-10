-- CTF-PENTEST SQLite schema(桌面版,modernc.org/sqlite,WAL)
-- 由上游 PostgreSQL schema(v0.3.30)整体迁移而来,写法为「终态形态」:
-- 直接按最新列集建表,不再携带上游为存量 PG 库准备的 ALTER/DO$$ 迁移块
-- (桌面版永远是全新空库,见 docs/FORK.md)。
-- 幂等:可重复执行(IF NOT EXISTS / OR REPLACE / DROP TRIGGER IF EXISTS)。
--
-- 类型映射:JSONB/数组→TEXT(JSON 字符串,Go 层已 marshal);CIDR/inet→TEXT;
-- TIMESTAMPTZ→TIMESTAMP(保留声明字样供驱动 time 解析),DEFAULT now()→CURRENT_TIMESTAMP;
-- BIGSERIAL→INTEGER PRIMARY KEY(rowid 别名)。now() 标量函数由 Go 侧注册(见 db.go)。

-- =====================================================================
-- A. 资产层:companies / assets / company_scope
-- =====================================================================

CREATE TABLE IF NOT EXISTS companies (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    nkey        TEXT NOT NULL UNIQUE,
    logo        TEXT,
    org_type    TEXT NOT NULL DEFAULT '',
    industry    TEXT NOT NULL DEFAULT '',
    website     TEXT NOT NULL DEFAULT '',
    address     TEXT NOT NULL DEFAULT '',
    parent_id   INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    importance  INTEGER NOT NULL DEFAULT 3,
    aliases     TEXT NOT NULL DEFAULT '[]',
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_companies_nkey ON companies(nkey);
DROP TRIGGER IF EXISTS trg_companies_upd;
CREATE TRIGGER trg_companies_upd BEFORE UPDATE ON companies
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE companies SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS assets (
    id              INTEGER PRIMARY KEY,
    type            TEXT NOT NULL CHECK (type IN (
                        'root_domain','ip','subdomain','app','service','endpoint'
                    )),
    company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    company_source  TEXT NOT NULL DEFAULT 'explicit'
                    CHECK (company_source IN ('explicit','scope')),
    task_ids        TEXT NOT NULL DEFAULT '[]',      -- JSON: BIGINT[]
    domain          TEXT,
    root_domain     TEXT,
    ip              TEXT,
    c_segment       TEXT,                            -- 原 CIDR
    port            INTEGER CHECK (port BETWEEN 1 AND 65535),
    icp             TEXT,
    bound_domains   TEXT NOT NULL DEFAULT '[]',      -- JSON: TEXT[]
    open_ports      TEXT NOT NULL DEFAULT '[]',      -- JSON: JSONB[]
    record_type     TEXT,
    record_value    TEXT,                            -- JSON: TEXT[]
    bundle_id       TEXT,
    app_name        TEXT,
    category        TEXT,
    app_description TEXT,
    app_icp         TEXT,
    url             TEXT,
    service_type    TEXT CHECK (service_type IN ('http','other')),
    service_name    TEXT,
    favicon_mmh3    TEXT,
    status_code     INTEGER,
    content_length  INTEGER,
    page_title      TEXT,
    technologies    TEXT NOT NULL DEFAULT '[]',      -- JSON: TEXT[]
    auth            TEXT NOT NULL DEFAULT '[]',      -- JSON: JSONB[]
    method          TEXT,
    params          TEXT NOT NULL DEFAULT '[]',      -- JSON: JSONB[]
    extra           TEXT NOT NULL DEFAULT '{}',      -- JSONB
    -- 资产增强(搜索引擎导入/人工标注/来源追踪,见 2026-12-03 设计):
    os              TEXT,                            -- 操作系统
    country         TEXT,
    city            TEXT,
    asn             TEXT,                            -- 自治系统号(引擎返回形态不一,存文本)
    org             TEXT,                            -- ASN 组织/运营商
    banner          TEXT,                            -- 服务 Banner,截断 2KB
    note            TEXT NOT NULL DEFAULT '',        -- 人工备注
    tags            TEXT NOT NULL DEFAULT '[]',      -- JSON: TEXT[]
    importance      TEXT NOT NULL DEFAULT '',        -- high|medium|low|''
    asset_status    TEXT NOT NULL DEFAULT '',        -- alive|offline|''
    source_type     TEXT NOT NULL DEFAULT '',        -- engine|file|agent|manual|''
    source_detail   TEXT NOT NULL DEFAULT '{}',      -- JSON {engine,query,file,...}
    batch_id        TEXT NOT NULL DEFAULT '',        -- 最近触碰批次 key(空值保留语义)
    created_by_batch TEXT NOT NULL DEFAULT '',       -- 首次创建批次 key,回滚依据
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- 资产模型 v2 投影列(真值在 asset_* 明细表;迁移时 ensureAssetModelV2 也会补):
    detail_kind          TEXT NOT NULL DEFAULT '',
    online_status        TEXT NOT NULL DEFAULT 'unknown',
    activity_level       TEXT NOT NULL DEFAULT 'unknown',
    activity_score       REAL NOT NULL DEFAULT 0,
    primary_category_id  INTEGER NOT NULL DEFAULT 0,
    network_position     TEXT NOT NULL DEFAULT 'unknown',
    privilege_count      INTEGER NOT NULL DEFAULT 0,
    foothold_count       INTEGER NOT NULL DEFAULT 0,
    access_path_count    INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_root_domain  ON assets(domain) WHERE type = 'root_domain';
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_ip           ON assets(ip)     WHERE type = 'ip';
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_subdomain    ON assets(domain, COALESCE(record_type,'')) WHERE type = 'subdomain';
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_app_bundle   ON assets(bundle_id) WHERE type = 'app' AND bundle_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_app_name     ON assets(app_name)  WHERE type = 'app' AND bundle_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_service_http ON assets(url) WHERE type = 'service' AND service_type = 'http';
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_service_other
    ON assets(COALESCE(domain,''), COALESCE(ip,''), port, service_name) WHERE type = 'service' AND service_type = 'other';
CREATE UNIQUE INDEX IF NOT EXISTS uq_av2_endpoint     ON assets(url, method) WHERE type = 'endpoint';
CREATE INDEX IF NOT EXISTS idx_av2_company      ON assets(company_id)       WHERE company_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_av2_company_type ON assets(company_id, type) WHERE company_id IS NOT NULL;
-- 上游 GIN 索引(数组包含检索)在 SQLite 无对应物,桌面版数据量以全表扫替代。
CREATE INDEX IF NOT EXISTS idx_av2_domain       ON assets(domain)      WHERE domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_av2_root_domain  ON assets(root_domain) WHERE root_domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_av2_ip           ON assets(ip)          WHERE ip IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_av2_last_seen    ON assets(last_seen DESC);
CREATE INDEX IF NOT EXISTS idx_av2_type_seen    ON assets(type, last_seen DESC);
-- 增强列的条件索引(idx_assets_country/asn/batch/status)只由
-- ensureAssetImportColumns 建:老库在本脚本执行时还没有这些列,
-- 这里建索引会让 applySchema 直接报 no such column、启动失败。
DROP TRIGGER IF EXISTS trg_av2_upd;
CREATE TRIGGER trg_av2_upd BEFORE UPDATE ON assets
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE assets SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 资产↔任务关联同步(上游 plpgsql 触发器 sync_task_asset_links 的 SQLite 版:
-- task_ids 为 JSON 数组,经 json_each 展开)。
DROP TRIGGER IF EXISTS trg_assets_task_links;
CREATE TRIGGER trg_assets_task_links AFTER UPDATE OF task_ids ON assets
    FOR EACH ROW
BEGIN
    -- 注意:触发器内语句的冲突解决算法会被外层语句(upsert=ABORT)覆盖,
    -- 因此这里必须用 WHERE NOT EXISTS 守卫去重,不能依赖 OR IGNORE/ON CONFLICT。
    INSERT INTO task_asset_links(task_id, asset_id, source, source_summary)
    SELECT t.id, NEW.id, 'system', '任务执行期间自动关联'
    FROM json_each(NEW.task_ids) j
    JOIN tasks t ON t.id = j.value AND t.deleted_at IS NULL
    WHERE NOT EXISTS (
        SELECT 1 FROM task_asset_links l
        WHERE l.task_id = t.id AND l.asset_id = NEW.id
    );
    DELETE FROM task_asset_links
    WHERE asset_id = NEW.id
      AND task_id NOT IN (SELECT value FROM json_each(NEW.task_ids));
END;

CREATE TABLE IF NOT EXISTS company_scope (
    id         INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('domain','ip','cidr','icp','keyword')),
    domain     TEXT,
    net        TEXT,
    value      TEXT CHECK (value IS NULL OR instr(value, char(0)) = 0),
    raw        TEXT NOT NULL CHECK (instr(raw, char(0)) = 0),
    reason     TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_sv2_domain UNIQUE (company_id, domain),
    CONSTRAINT uq_sv2_net    UNIQUE (company_id, net),
    CONSTRAINT ck_company_scope_payload CHECK (
        (kind = 'domain' AND domain IS NOT NULL AND net IS NULL AND value IS NULL)
        OR (kind IN ('ip','cidr') AND domain IS NULL AND net IS NOT NULL AND value IS NULL)
        OR (kind IN ('icp','keyword') AND domain IS NULL AND net IS NULL AND value IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_sv2_domain  ON company_scope(domain)   WHERE kind = 'domain';
CREATE UNIQUE INDEX IF NOT EXISTS uq_sv2_value ON company_scope(company_id, kind, value) WHERE kind IN ('icp','keyword');
CREATE INDEX IF NOT EXISTS idx_sv2_icp ON company_scope(value) WHERE kind = 'icp';
CREATE INDEX IF NOT EXISTS idx_sv2_company ON company_scope(company_id);

-- =====================================================================
-- B. 推理探索层
-- =====================================================================
CREATE TABLE IF NOT EXISTS explorations (
    id          INTEGER PRIMARY KEY,
    description TEXT,
    goal        TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','achieved','failed')),
    round_no    INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS trg_exp_upd;
CREATE TRIGGER trg_exp_upd BEFORE UPDATE ON explorations
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE explorations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS exploration_nodes (
    id             INTEGER PRIMARY KEY,
    exploration_id INTEGER NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
    kind           TEXT NOT NULL,
    payload        TEXT NOT NULL DEFAULT '{}',
    priority       INTEGER NOT NULL DEFAULT 0,
    state          TEXT NOT NULL DEFAULT 'open',
    origin         TEXT,
    owner          TEXT,
    blocked_reason TEXT,
    delete_reason  TEXT,
    content_version   INTEGER NOT NULL DEFAULT 0,
    cold_since_round  INTEGER,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at   TIMESTAMP,
    CONSTRAINT ck_node_kind CHECK (kind IN ('begin','goal','intent','fact','finding','hint','digest')),
    CONSTRAINT ck_node_state CHECK (
        (kind='begin'   AND state IN ('open')) OR
        (kind='intent'  AND state IN ('open','running','paused','done','blocked','exhausted','stopped','deleted')) OR
        (kind='goal'    AND state IN ('open','met','abandoned')) OR
        (kind='fact'    AND state IN ('confirmed','dismissed','origin')) OR
        (kind='finding' AND state IN ('confirmed','dismissed')) OR
        (kind='hint'    AND state IN ('active','consumed')) OR
        (kind='digest'  AND state IN ('active','superseded'))
    )
);
CREATE INDEX IF NOT EXISTS idx_expnodes_part     ON exploration_nodes(exploration_id, kind);
CREATE INDEX IF NOT EXISTS idx_expnodes_frontier ON exploration_nodes(exploration_id, priority DESC)
    WHERE kind='intent' AND state='open';
DROP TRIGGER IF EXISTS trg_expnodes_upd;
CREATE TRIGGER trg_expnodes_upd BEFORE UPDATE ON exploration_nodes
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE exploration_nodes SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS exploration_edges (
    exploration_id INTEGER NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
    src_id         INTEGER NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
    dst_id         INTEGER NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
    rel            TEXT NOT NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (exploration_id, src_id, rel, dst_id),
    CONSTRAINT ck_edge_noself CHECK (src_id <> dst_id),
    CONSTRAINT ck_edge_rel CHECK (rel IN ('spawns','derived_from','yields','proves','covers'))
);
CREATE INDEX IF NOT EXISTS idx_expedges_src ON exploration_edges(src_id, rel);
CREATE INDEX IF NOT EXISTS idx_expedges_dst ON exploration_edges(dst_id, rel);

CREATE TABLE IF NOT EXISTS exploration_anchors (
    node_id   INTEGER NOT NULL REFERENCES exploration_nodes(id) ON DELETE CASCADE,
    asset_id  INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    PRIMARY KEY (node_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_anchor_asset ON exploration_anchors(asset_id);

-- task_constraints: 运营者编写的操作约束(allow/deny),见上游同名表。
CREATE TABLE IF NOT EXISTS task_constraints (
    id             INTEGER PRIMARY KEY,
    exploration_id INTEGER NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
    kind           TEXT NOT NULL CHECK (kind IN ('allow','deny')),
    text           TEXT NOT NULL,
    origin         TEXT,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_constraints_exp ON task_constraints(exploration_id);

CREATE TABLE IF NOT EXISTS activity (
    id                 INTEGER PRIMARY KEY,
    exploration_id     INTEGER NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
    node_id            INTEGER REFERENCES exploration_nodes(id) ON DELETE SET NULL,
    worker             TEXT,
    kind               TEXT,
    tool               TEXT,
    tool_use_id        TEXT,
    is_error           BOOLEAN NOT NULL DEFAULT 0,
    summary            TEXT,
    detail             TEXT,
    metadata           TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
    main_seg           INTEGER,
    input_tokens       INTEGER,
    output_tokens      INTEGER,
    cache_read_tokens  INTEGER,
    cache_write_tokens INTEGER,
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_act_node  ON activity(exploration_id, node_id, id);
CREATE INDEX IF NOT EXISTS idx_act_since ON activity(exploration_id, id);
CREATE INDEX IF NOT EXISTS idx_act_tool_call ON activity(exploration_id, tool_use_id, id)
  WHERE kind IN ('tool_use', 'tool_result');
CREATE INDEX IF NOT EXISTS idx_act_worker ON activity(exploration_id, worker, id);
CREATE INDEX IF NOT EXISTS idx_act_main_seg ON activity(exploration_id, main_seg, id)
    WHERE worker='mainagent';
-- 上游 INCLUDE 索引(SQLite 无 INCLUDE):降级为普通索引。
CREATE INDEX IF NOT EXISTS idx_act_result_usage ON activity(exploration_id)
    WHERE kind='result';
CREATE INDEX IF NOT EXISTS idx_act_latest ON activity(exploration_id, created_at DESC);

-- main_sessions:任务主 agent 会话分段(新建会话 seq>=1;0 隐式)。
CREATE TABLE IF NOT EXISTS main_sessions (
    exploration_id INTEGER NOT NULL REFERENCES explorations(id) ON DELETE CASCADE,
    seq            INTEGER NOT NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (exploration_id, seq)
);

-- =====================================================================
-- C. LLM profiles
-- =====================================================================
CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS llm_profiles (
    id               INTEGER PRIMARY KEY,
    name             TEXT NOT NULL UNIQUE,
    format           TEXT NOT NULL CHECK (format IN ('openai','anthropic','openai-responses','jev')),
    base_url         TEXT,
    proxy            TEXT,
    model            TEXT NOT NULL,
    api_key          TEXT,
    api_key_hint     TEXT,
    rate_per_second  REAL NOT NULL DEFAULT 0,
    rate_per_minute  REAL NOT NULL DEFAULT 0,
    context_window_k INTEGER NOT NULL DEFAULT 0,
    reasoning_effort TEXT NOT NULL DEFAULT '',
    thinking_type    TEXT NOT NULL DEFAULT '',
    is_default       BOOLEAN NOT NULL DEFAULT 0,
    priority         INTEGER NOT NULL DEFAULT 0,
    pool_exclude     BOOLEAN NOT NULL DEFAULT 0,
    streaming        BOOLEAN NOT NULL DEFAULT 1,
    max_tokens       INTEGER NOT NULL DEFAULT 0,
    max_tokens_field TEXT NOT NULL DEFAULT '' CHECK (max_tokens_field IN ('','max_completion_tokens')),
    session_header_key TEXT NOT NULL DEFAULT '',
    retry_connect_attempts    INTEGER NOT NULL DEFAULT 0,
    retry_connect_interval_ms INTEGER NOT NULL DEFAULT 0,
    retry_empty_attempts      INTEGER NOT NULL DEFAULT 0,
    retry_empty_interval_ms   INTEGER NOT NULL DEFAULT 0,
    retry_stream_attempts     INTEGER NOT NULL DEFAULT 0,
    retry_stream_interval_ms  INTEGER NOT NULL DEFAULT 0,
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT llm_profiles_max_tokens_check CHECK (max_tokens >= 0),
    CONSTRAINT llm_profiles_retry_check CHECK (
        retry_connect_attempts >= -1 AND retry_empty_attempts >= -1 AND retry_stream_attempts >= -1
        AND retry_connect_interval_ms >= 0 AND retry_empty_interval_ms >= 0 AND retry_stream_interval_ms >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_llm_one_default ON llm_profiles(is_default) WHERE is_default;
DROP TRIGGER IF EXISTS trg_llm_upd;
CREATE TRIGGER trg_llm_upd BEFORE UPDATE ON llm_profiles
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE llm_profiles SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- LLM 轮询熔断状态(重启后不丢冷却窗口)。
CREATE TABLE IF NOT EXISTS llm_profile_health (
    profile_id  INTEGER PRIMARY KEY REFERENCES llm_profiles(id) ON DELETE CASCADE,
    fails       INTEGER NOT NULL DEFAULT 0,
    trips       INTEGER NOT NULL DEFAULT 0,
    open_until  TIMESTAMP,
    last_error  TEXT NOT NULL DEFAULT '',
    last_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================================
-- D. 任务层
-- =====================================================================
CREATE TABLE IF NOT EXISTS task_categories (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    nkey       TEXT NOT NULL UNIQUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_categories_name ON task_categories(name, id);
DROP TRIGGER IF EXISTS trg_task_categories_upd;
CREATE TRIGGER trg_task_categories_upd BEFORE UPDATE ON task_categories
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_categories SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS tasks (
    id             INTEGER PRIMARY KEY,
    name           TEXT NOT NULL DEFAULT '',
    category_id    INTEGER REFERENCES task_categories(id) ON DELETE SET NULL,
    description    TEXT NOT NULL,
    goal           TEXT NOT NULL,
    exploration_id INTEGER NOT NULL UNIQUE
                     REFERENCES explorations(id) ON DELETE RESTRICT,
    status         TEXT NOT NULL DEFAULT 'created'
                     CHECK (status IN ('created','running','paused','done','failed','timeout')),
    paused         BOOLEAN NOT NULL DEFAULT 0,
    pause_reason   TEXT NOT NULL DEFAULT '',
    queued         BOOLEAN NOT NULL DEFAULT 0,
    queued_at      TIMESTAMP,
    queue_mode     TEXT NOT NULL DEFAULT '',
    llm_profile_id INTEGER REFERENCES llm_profiles(id) ON DELETE SET NULL,
    active_llm_profile_id INTEGER REFERENCES llm_profiles(id) ON DELETE SET NULL,
    llm_chain_revision INTEGER NOT NULL DEFAULT 0,
    company_id     INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    parent_ref     TEXT,
    timeout_seconds INTEGER NOT NULL DEFAULT 0,
    no_result_seconds INTEGER NOT NULL DEFAULT 0,
    no_result_min_findings INTEGER NOT NULL DEFAULT 1,
    no_result_min_severity TEXT NOT NULL DEFAULT '',
    no_result_base_seconds INTEGER NOT NULL DEFAULT 0,
    no_result_checked_at TIMESTAMP,
    stop_reason TEXT NOT NULL DEFAULT '',
    plan_heartbeat_seconds INTEGER NOT NULL DEFAULT 300,
    coverage_enabled BOOLEAN NOT NULL DEFAULT 1,
    worker_count   INTEGER NOT NULL DEFAULT 0,
    pinned_at      TIMESTAMP,
    first_run_at   TIMESTAMP,
    deadline_at    TIMESTAMP,
    active_run_seconds INTEGER NOT NULL DEFAULT 0,
    run_segment_started_at TIMESTAMP,
    archived_at    TIMESTAMP,
    deleted_at     TIMESTAMP,
    completed_at   TIMESTAMP,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    remark         TEXT NOT NULL DEFAULT '',
    share_global_assets BOOLEAN NOT NULL DEFAULT 0,
    schedule_paused BOOLEAN NOT NULL DEFAULT 0,
    schedule_manual_until TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tasks_alive  ON tasks(created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)          WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_category ON tasks(category_id, created_at DESC)
    WHERE deleted_at IS NULL AND category_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_pinned ON tasks(pinned_at DESC)
    WHERE deleted_at IS NULL AND pinned_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_archived ON tasks(archived_at DESC)
    WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_llm_profile ON tasks(llm_profile_id) WHERE llm_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_active_llm_profile ON tasks(active_llm_profile_id) WHERE active_llm_profile_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_tasks_upd;
CREATE TRIGGER trg_tasks_upd BEFORE UPDATE ON tasks
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE tasks SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 冷归档仅存紧凑元数据;完整载荷在 data/archives/tasks 下的 .tar.zst。
CREATE TABLE IF NOT EXISTS task_archives (
    id                         INTEGER PRIMARY KEY,
    task_id                    INTEGER NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    state                      TEXT NOT NULL DEFAULT 'archive_queued' CHECK (state IN (
                                   'archive_queued','archiving','archive_failed','ready',
                                   'restore_queued','restoring','restore_failed',
                                   'delete_queued','deleting','delete_failed'
                               )),
    phase                      TEXT NOT NULL DEFAULT 'queued',
    progress                   INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    error                      TEXT NOT NULL DEFAULT '',
    warnings                   TEXT NOT NULL DEFAULT '[]',
    format_version             INTEGER NOT NULL DEFAULT 2,
    archive_path               TEXT NOT NULL DEFAULT '',
    sha256                     TEXT NOT NULL DEFAULT '',
    original_size              INTEGER NOT NULL DEFAULT 0,
    compressed_size            INTEGER NOT NULL DEFAULT 0,
    task_name                  TEXT NOT NULL DEFAULT '',
    task_description           TEXT NOT NULL DEFAULT '',
    task_goal                  TEXT NOT NULL DEFAULT '',
    original_status            TEXT NOT NULL DEFAULT '',
    category_id_snapshot       INTEGER,
    category_name_snapshot     TEXT NOT NULL DEFAULT '',
    source_task_ids            TEXT NOT NULL DEFAULT '[]',
    remaining_timeout_seconds  INTEGER NOT NULL DEFAULT 0,
    data_counts                TEXT NOT NULL DEFAULT '{}',
    aggregate_stats            TEXT NOT NULL DEFAULT '{}',
    archived_at                TIMESTAMP,
    requested_at               TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                 TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_archives_state ON task_archives(state, requested_at, id);
CREATE INDEX IF NOT EXISTS idx_task_archives_archived ON task_archives(archived_at DESC, id DESC);
DROP TRIGGER IF EXISTS trg_task_archives_upd;
CREATE TRIGGER trg_task_archives_upd BEFORE UPDATE ON task_archives
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_archives SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 任务描述/目标预设。nkey 为规范化去重标识。
CREATE TABLE IF NOT EXISTS task_templates (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    nkey        TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL,
    goal        TEXT NOT NULL,
    remark      TEXT NOT NULL DEFAULT '',
    category_id     INTEGER REFERENCES task_categories(id) ON DELETE SET NULL,
    intercept_rules TEXT NOT NULL DEFAULT '[]',
    worker_count INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_templates_updated ON task_templates(updated_at DESC, id DESC);
DROP TRIGGER IF EXISTS trg_task_templates_upd;
CREATE TRIGGER trg_task_templates_upd BEFORE UPDATE ON task_templates
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_templates SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 任务上下文直接继承(不递归)。
CREATE TABLE IF NOT EXISTS task_relations (
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    source_task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (task_id, source_task_id),
    CONSTRAINT ck_task_relation_not_self CHECK (task_id <> source_task_id)
);
CREATE INDEX IF NOT EXISTS idx_task_relations_source ON task_relations(source_task_id);

-- 任务/资产来源记录(补充 legacy task_ids 关联;同步触发器见 assets 后)。
CREATE TABLE IF NOT EXISTS task_asset_links (
    task_id          INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    asset_id         INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    source           TEXT NOT NULL DEFAULT 'system',
    source_summary   TEXT NOT NULL DEFAULT '',
    source_node_id   INTEGER REFERENCES exploration_nodes(id) ON DELETE SET NULL,
    network_position TEXT NOT NULL DEFAULT 'unknown',
    access_path_id   INTEGER NOT NULL DEFAULT 0,
    engagement_state TEXT NOT NULL DEFAULT 'discovered',
    first_seen_at    TIMESTAMP,
    last_seen_at     TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (task_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_task_asset_links_asset ON task_asset_links(asset_id, task_id);
CREATE INDEX IF NOT EXISTS idx_task_asset_links_node ON task_asset_links(source_node_id)
    WHERE source_node_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_task_asset_links_upd;
CREATE TRIGGER trg_task_asset_links_upd BEFORE UPDATE ON task_asset_links
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_asset_links SET updated_at = CURRENT_TIMESTAMP
    WHERE task_id = NEW.task_id AND asset_id = NEW.asset_id;
END;

-- 任务级 LLM 故障转移链(顺序;配额耗尽跳过直至重置)。
CREATE TABLE IF NOT EXISTS task_llm_profiles (
    task_id          INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    profile_id       INTEGER NOT NULL REFERENCES llm_profiles(id) ON DELETE CASCADE,
    position         INTEGER NOT NULL CHECK (position >= 0),
    status           TEXT NOT NULL DEFAULT 'ready'
                       CHECK (status IN ('ready','quota_exhausted')),
    last_error       TEXT,
    exhausted_at     TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (task_id, profile_id),
    UNIQUE (task_id, position)
);
CREATE INDEX IF NOT EXISTS idx_task_llm_profiles_order ON task_llm_profiles(task_id, position);
CREATE INDEX IF NOT EXISTS idx_task_llm_profiles_profile ON task_llm_profiles(profile_id, task_id);
DROP TRIGGER IF EXISTS trg_task_llm_profiles_upd;
CREATE TRIGGER trg_task_llm_profiles_upd BEFORE UPDATE ON task_llm_profiles
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_llm_profiles SET updated_at = CURRENT_TIMESTAMP
    WHERE task_id = NEW.task_id AND profile_id = NEW.profile_id;
END;

-- 任务测试范围(覆盖度分母 + 授权边界)。
CREATE TABLE IF NOT EXISTS task_scope (
    id          INTEGER PRIMARY KEY,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('company','root_domain','subdomain','ip','cidr','icp','keyword')),
    company_id  INTEGER REFERENCES companies(id) ON DELETE CASCADE,
    domain      TEXT,
    net         TEXT,
    value       TEXT,
    source      TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','agent','manual')),
    reason      TEXT,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_task_scope_v2 ON task_scope(
    task_id, kind, COALESCE(domain,''), COALESCE(net,''), COALESCE(company_id,0), COALESCE(value,''));
CREATE INDEX IF NOT EXISTS idx_ts_domain  ON task_scope(domain) WHERE kind IN ('root_domain','subdomain');
CREATE INDEX IF NOT EXISTS idx_ts_company ON task_scope(company_id) WHERE kind = 'company';

-- =====================================================================
-- E. Agents / 提示词模板 / 变量目录
-- =====================================================================
CREATE TABLE IF NOT EXISTS agents (
    id                INTEGER PRIMARY KEY,
    key               TEXT NOT NULL UNIQUE CHECK (key GLOB '[a-z][a-z0-9_]*'),
    name              TEXT NOT NULL,
    description       TEXT,
    role              TEXT NOT NULL,
    builtin           BOOLEAN NOT NULL DEFAULT 1,
    enabled           BOOLEAN NOT NULL DEFAULT 1,
    llm_profile_id    INTEGER REFERENCES llm_profiles(id) ON DELETE SET NULL,
    current_prompt_id INTEGER,
    max_turns         INTEGER NOT NULL DEFAULT 0,
    run_seconds       INTEGER NOT NULL DEFAULT 1200,
    web_search        BOOLEAN NOT NULL DEFAULT 0,
    interactive_shell BOOLEAN NOT NULL DEFAULT 0,
    wrapup_prompt     TEXT NOT NULL DEFAULT '',
    wrapup_max_turns  INTEGER NOT NULL DEFAULT 0,
    task_timeout_wrapup_prompt    TEXT NOT NULL DEFAULT '',
    task_timeout_wrapup_max_turns INTEGER NOT NULL DEFAULT 0,
    trigger_run_mode     TEXT    NOT NULL DEFAULT 'serial'  CHECK (trigger_run_mode IN ('serial','parallel')),
    trigger_merge_mode   TEXT    NOT NULL DEFAULT 'all' CHECK (trigger_merge_mode IN ('by_task','all','none')),
    trigger_max_parallel INTEGER NOT NULL DEFAULT 5,
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT agents_role_ck CHECK (role IN ('goals','main','planner','worker','assistant'))
);
CREATE INDEX IF NOT EXISTS idx_agents_llm_profile ON agents(llm_profile_id) WHERE llm_profile_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_agents_upd;
CREATE TRIGGER trg_agents_upd BEFORE UPDATE ON agents
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE agents SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS agent_prompts (
    id            INTEGER PRIMARY KEY,
    agent_id      INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    version       INTEGER NOT NULL,
    template_text TEXT NOT NULL,
    note          TEXT,
    updated_by    TEXT,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (agent_id, version)
);
-- 循环外键(agents.current_prompt_id→agent_prompts.id,ON DELETE SET NULL)
-- SQLite 无法对既有表补外键,以触发器等价实现。
DROP TRIGGER IF EXISTS trg_agent_prompts_null_current;
CREATE TRIGGER trg_agent_prompts_null_current AFTER DELETE ON agent_prompts
    FOR EACH ROW
BEGIN
    UPDATE agents SET current_prompt_id = NULL WHERE current_prompt_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS agent_prompt_vars (
    id          INTEGER PRIMARY KEY,
    agent_id    INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    var_name    TEXT NOT NULL,
    description TEXT,
    example     TEXT,
    source      TEXT NOT NULL CHECK (source IN ('exploration','runtime','distilled')),
    UNIQUE (agent_id, var_name)
);

-- =====================================================================
-- F. MCP 服务
-- =====================================================================
CREATE TABLE IF NOT EXISTS mcp_servers (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    transport   TEXT NOT NULL CHECK (transport IN ('stdio','http','sse')),
    command     TEXT,
    args        TEXT NOT NULL DEFAULT '[]',
    env         TEXT NOT NULL DEFAULT '{}',
    url         TEXT,
    enabled     BOOLEAN NOT NULL DEFAULT 1,
    insecure    BOOLEAN NOT NULL DEFAULT 0,
    tool_filter TEXT NOT NULL DEFAULT '[]', -- JSON: 允许暴露的 raw 工具名；空数组=全部
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS trg_mcp_upd;
CREATE TRIGGER trg_mcp_upd BEFORE UPDATE ON mcp_servers
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE mcp_servers SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 默认数据源占位:ScopeSentry 资产同步 MCP(留空、未启用)。
INSERT INTO mcp_servers (name, transport, url, env, enabled)
VALUES ('ScopeSentry', 'http', NULL, '{"X-API-Key":""}', 0)
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS mcp_tools_cache (
    id            INTEGER PRIMARY KEY,
    server_id     INTEGER NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
    tool_name     TEXT NOT NULL,
    description   TEXT,
    schema        TEXT,
    discovered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (server_id, tool_name)
);

-- =====================================================================
-- G. 可见性:agent × mcp / skill
-- =====================================================================
CREATE TABLE IF NOT EXISTS agent_visibility (
    agent_id      INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    resource_kind TEXT   NOT NULL CHECK (resource_kind IN ('mcp')),
    resource_id   INTEGER NOT NULL,
    mcp_tool_name TEXT   NOT NULL DEFAULT '',
    enabled       BOOLEAN NOT NULL DEFAULT 1,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, resource_kind, resource_id, mcp_tool_name)
);
CREATE INDEX IF NOT EXISTS idx_vis_resource ON agent_visibility(resource_kind, resource_id);

CREATE TABLE IF NOT EXISTS agent_skill_visibility (
    agent_id   INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    skill_name TEXT   NOT NULL,
    enabled    BOOLEAN NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (agent_id, skill_name)
);
CREATE INDEX IF NOT EXISTS idx_askv_skill ON agent_skill_visibility(skill_name);

-- Skill 调用账本(不设外键,删除后统计保留)。
CREATE TABLE IF NOT EXISTS skill_usage (
    id             INTEGER PRIMARY KEY,
    ts             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    skill          TEXT NOT NULL,
    agent_key      TEXT,
    task_id        INTEGER,
    exploration_id INTEGER,
    intent_id      INTEGER,
    session_id     TEXT,
    args_len       INTEGER NOT NULL DEFAULT 0,
    found          BOOLEAN NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_skill_usage_skill ON skill_usage(skill, ts DESC);
CREATE INDEX IF NOT EXISTS idx_skill_usage_task  ON skill_usage(task_id);

-- 工具调用账本(不设外键)。
CREATE TABLE IF NOT EXISTS tool_usage (
    id             INTEGER PRIMARY KEY,
    ts             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tool_key       TEXT NOT NULL,
    agent_key      TEXT,
    task_id        INTEGER,
    exploration_id INTEGER,
    intent_id      INTEGER,
    session_id     TEXT
);
CREATE INDEX IF NOT EXISTS idx_tool_usage_tool ON tool_usage(tool_key, ts DESC);
CREATE INDEX IF NOT EXISTS idx_tool_usage_task ON tool_usage(task_id);

-- =====================================================================
-- H. 内置工具目录
-- =====================================================================
CREATE TABLE IF NOT EXISTS tools (
    key         TEXT PRIMARY KEY,
    system      BOOLEAN NOT NULL DEFAULT 1,
    description TEXT    NOT NULL DEFAULT '',
    schema      TEXT    NOT NULL DEFAULT '{}',
    agents      TEXT    NOT NULL DEFAULT '[]',
    enabled     BOOLEAN NOT NULL DEFAULT 1,
    kind        TEXT    NOT NULL DEFAULT 'builtin',
    exec        TEXT    NOT NULL DEFAULT '{}',
    deferred    BOOLEAN NOT NULL DEFAULT 0,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS trg_tools_upd;
CREATE TRIGGER trg_tools_upd BEFORE UPDATE ON tools
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE tools SET updated_at = CURRENT_TIMESTAMP WHERE key = NEW.key;
END;

-- =====================================================================
-- I. 会话(对话页)
-- =====================================================================
CREATE TABLE IF NOT EXISTS conversations (
    id             INTEGER PRIMARY KEY,
    agent_key      TEXT NOT NULL,
    title          TEXT NOT NULL DEFAULT '',
    llm_profile_id INTEGER REFERENCES llm_profiles(id) ON DELETE SET NULL,
    task_id        INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    pinned_at      TIMESTAMP,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_conversations_llm_profile ON conversations(llm_profile_id) WHERE llm_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_pinned ON conversations(pinned_at DESC) WHERE pinned_at IS NOT NULL;
DROP TRIGGER IF EXISTS trg_conversations_upd;
CREATE TRIGGER trg_conversations_upd BEFORE UPDATE ON conversations
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;
-- 删除会话时停止未结束的复测(上游 stop_deleted_conversation_retest)。
DROP TRIGGER IF EXISTS trg_conversation_retest_delete;
CREATE TRIGGER trg_conversation_retest_delete BEFORE DELETE ON conversations
    FOR EACH ROW
BEGIN
    UPDATE finding_retests SET status='stopped', error='复测会话已删除', finished_at=CURRENT_TIMESTAMP
    WHERE conversation_id=OLD.id AND status IN ('pending','running');
END;

CREATE TABLE IF NOT EXISTS conversation_activities (
    id                 INTEGER PRIMARY KEY,
    conversation_id    INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    worker             TEXT,
    kind               TEXT,
    tool               TEXT,
    tool_use_id        TEXT,
    is_error           BOOLEAN NOT NULL DEFAULT 0,
    summary            TEXT,
    detail             TEXT,
    input_tokens       INTEGER,
    output_tokens      INTEGER,
    cache_read_tokens  INTEGER,
    cache_write_tokens INTEGER,
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_conv_act ON conversation_activities(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_conv_act_tool_call ON conversation_activities(conversation_id, tool_use_id, id)
  WHERE kind IN ('tool_use', 'tool_result');

-- =====================================================================
-- J. Agent 触发器
-- =====================================================================
CREATE TABLE IF NOT EXISTS agent_triggers (
    id                          INTEGER PRIMARY KEY,
    agent_key                   TEXT NOT NULL,
    enabled                     BOOLEAN NOT NULL DEFAULT 1,
    interval_sec                INTEGER NOT NULL DEFAULT 0,
    on_finding                  BOOLEAN NOT NULL DEFAULT 0,
    on_goal_met                 BOOLEAN NOT NULL DEFAULT 0,
    on_task_timeout             BOOLEAN NOT NULL DEFAULT 0,
    on_tool_call                BOOLEAN NOT NULL DEFAULT 0,
    on_task_create              BOOLEAN NOT NULL DEFAULT 0,
    interval_message            TEXT NOT NULL DEFAULT '',
    finding_message             TEXT NOT NULL DEFAULT '',
    goal_message                TEXT NOT NULL DEFAULT '',
    task_timeout_message        TEXT NOT NULL DEFAULT '',
    tool_call_message           TEXT NOT NULL DEFAULT '',
    task_create_message         TEXT NOT NULL DEFAULT '',
    tool_names                  TEXT NOT NULL DEFAULT '',
    last_fire                   TIMESTAMP,
    created_at                  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_agent_triggers_agent ON agent_triggers(agent_key);
DROP TRIGGER IF EXISTS trg_agent_triggers_upd;
CREATE TRIGGER trg_agent_triggers_upd BEFORE UPDATE ON agent_triggers
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE agent_triggers SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS scheduler_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);

-- =====================================================================
-- J1. 日历任务计划
-- =====================================================================
CREATE TABLE IF NOT EXISTS task_schedules (
    id                 INTEGER PRIMARY KEY,
    name               TEXT NOT NULL,
    enabled            BOOLEAN NOT NULL DEFAULT 1,
    timezone_mode      TEXT NOT NULL DEFAULT 'beijing'
                       CHECK (timezone_mode IN ('beijing','system')),
    schedule_type      TEXT NOT NULL DEFAULT 'weekly'
                       CHECK (schedule_type IN ('once','weekly')),
    run_date           DATE,
    end_date           DATE,
    weekdays           TEXT NOT NULL DEFAULT '',
    start_time         TIME NOT NULL,
    end_time           TIME,
    start_immediately  BOOLEAN NOT NULL DEFAULT 0,
    status             TEXT NOT NULL DEFAULT 'waiting'
                       CHECK (status IN ('waiting','running','outside','completed','error','paused')),
    last_window_key    TEXT NOT NULL DEFAULT '',
    last_transition_at TIMESTAMP,
    last_error         TEXT NOT NULL DEFAULT '',
    remark             TEXT NOT NULL DEFAULT '',
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((schedule_type = 'once' AND run_date IS NOT NULL) OR
           (schedule_type = 'weekly' AND run_date IS NULL)),
    CHECK ((schedule_type = 'once') OR weekdays <> '')
);
CREATE INDEX IF NOT EXISTS idx_task_schedules_enabled ON task_schedules(enabled, id);
DROP TRIGGER IF EXISTS trg_task_schedules_upd;
CREATE TRIGGER trg_task_schedules_upd BEFORE UPDATE ON task_schedules
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_schedules SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS task_schedule_tasks (
    schedule_id INTEGER NOT NULL REFERENCES task_schedules(id) ON DELETE CASCADE,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    paused_by_schedule BOOLEAN NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (schedule_id, task_id)
);
CREATE INDEX IF NOT EXISTS idx_task_schedule_tasks_task ON task_schedule_tasks(task_id);

-- =====================================================================
-- K. 拦截规则
-- =====================================================================
CREATE TABLE IF NOT EXISTS intercept_rules (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    enabled         BOOLEAN NOT NULL DEFAULT 1,
    priority        INTEGER NOT NULL DEFAULT 0,
    match_target    TEXT NOT NULL CHECK (match_target IN ('tool_name', 'tool_input')),
    match_type      TEXT NOT NULL CHECK (match_type IN ('string', 'regex')),
    pattern         TEXT NOT NULL,
    action          TEXT NOT NULL CHECK (action IN ('allow', 'deny', 'ask')),
    message         TEXT NOT NULL DEFAULT '',
    timeout_enabled BOOLEAN NOT NULL DEFAULT 1,
    timeout_seconds INTEGER NOT NULL DEFAULT 60,
    timeout_action  TEXT    NOT NULL DEFAULT 'deny',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS trg_intercept_rules_upd;
CREATE TRIGGER trg_intercept_rules_upd BEFORE UPDATE ON intercept_rules
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE intercept_rules SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS intercept_pending (
    id              INTEGER PRIMARY KEY,
    rule_id         INTEGER REFERENCES intercept_rules(id) ON DELETE SET NULL,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    task_id         TEXT,
    agent_name      TEXT NOT NULL DEFAULT '',
    tool_name       TEXT NOT NULL,
    tool_input      TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'allowed', 'denied', 'timeout')),
    reason          TEXT NOT NULL DEFAULT '',
    audit           TEXT,
    decision_source TEXT NOT NULL DEFAULT '',
    decided_at      TIMESTAMP,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_intercept_pending_status ON intercept_pending(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_intercept_pending_task   ON intercept_pending(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_intercept_pending_created ON intercept_pending(created_at DESC);

-- =====================================================================
-- L. 漏洞发现持久化
-- =====================================================================
CREATE TABLE IF NOT EXISTS findings (
    id          INTEGER PRIMARY KEY,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    node_id     INTEGER REFERENCES exploration_nodes(id) ON DELETE SET NULL,
    vulnclass   TEXT NOT NULL DEFAULT '',
    name        TEXT NOT NULL DEFAULT '',
    severity    TEXT NOT NULL DEFAULT '',
    summary     TEXT NOT NULL DEFAULT '',
    evidence    TEXT NOT NULL DEFAULT '',
    worker      TEXT NOT NULL DEFAULT '',
    asset_ids   TEXT NOT NULL DEFAULT '[]',
    endpoint    TEXT NOT NULL DEFAULT '',
    parameter   TEXT NOT NULL DEFAULT '',
    confidence  TEXT NOT NULL DEFAULT 'suspected',
    evidence_type TEXT NOT NULL DEFAULT 'unknown',
    dedup_key   TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending',
    report      TEXT NOT NULL DEFAULT '',
    report_conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    evidence_version BIGINT NOT NULL DEFAULT 0,
    report_evidence_version BIGINT NOT NULL DEFAULT 0,
    exploit_status TEXT NOT NULL DEFAULT 'not_tested',
    exploited_at   TIMESTAMP,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_findings_task ON findings(task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_findings_time ON findings(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status, created_at DESC);
-- 「按资产」反查(上游 GIN @> 索引):SQLite 用 json_each 全扫替代,量级可接受。

-- 手动复测(独立会话;结论与处置状态分开)。
CREATE TABLE IF NOT EXISTS finding_retests (
    id INTEGER PRIMARY KEY,
    finding_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    conversation_id INTEGER UNIQUE REFERENCES conversations(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','completed','failed','stopped')),
    verdict TEXT NOT NULL DEFAULT '' CHECK (verdict IN ('','reproduced','fixed','inconclusive')),
    notes TEXT NOT NULL DEFAULT '',
    snapshot TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    evidence TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMP,
    finished_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_finding_retests_history ON finding_retests(finding_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_finding_retests_active ON finding_retests(finding_id)
    WHERE status IN ('pending','running');

CREATE TABLE IF NOT EXISTS traffic_evidence_snapshots (
    id TEXT PRIMARY KEY,
    source_traffic_id TEXT NOT NULL,
    captured_at INTEGER NOT NULL,
    url TEXT NOT NULL,
    method TEXT NOT NULL,
    status INTEGER NOT NULL,
    content_type TEXT NOT NULL DEFAULT '',
    req_head TEXT NOT NULL,
    resp_head TEXT NOT NULL,
    req_hash TEXT NOT NULL,
    resp_hash TEXT NOT NULL,
    req_len INTEGER NOT NULL,
    resp_len INTEGER NOT NULL,
    unreferenced_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS finding_traffic_bindings (
    id INTEGER PRIMARY KEY,
    finding_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES traffic_evidence_snapshots(id),
    role TEXT NOT NULL DEFAULT 'supporting',
    note TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(finding_id, snapshot_id)
);
CREATE INDEX IF NOT EXISTS idx_finding_traffic_order ON finding_traffic_bindings(finding_id, position, id);
CREATE INDEX IF NOT EXISTS idx_finding_traffic_snapshot ON finding_traffic_bindings(snapshot_id);

-- =====================================================================
-- M. 后端日志持久化
-- =====================================================================
CREATE TABLE IF NOT EXISTS server_logs (
    id         INTEGER PRIMARY KEY,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    level      TEXT NOT NULL DEFAULT 'info',
    tag        TEXT NOT NULL DEFAULT '',
    text       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_server_logs_id ON server_logs(id DESC);

-- /btw 独立历史与主会话检查点。
CREATE TABLE IF NOT EXISTS side_question_sessions (
    session_key TEXT PRIMARY KEY,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    exploration_id INTEGER REFERENCES explorations(id) ON DELETE CASCADE,
    intent_id INTEGER REFERENCES exploration_nodes(id) ON DELETE CASCADE,
    approval_id INTEGER REFERENCES intercept_pending(id) ON DELETE CASCADE,
    run_id INTEGER NOT NULL,
    version INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 0,
    memory TEXT NOT NULL DEFAULT '{}',
    CHECK (approval_id IS NOT NULL OR
        (conversation_id IS NOT NULL AND task_id IS NULL AND exploration_id IS NULL AND intent_id IS NULL)
        OR (conversation_id IS NULL AND task_id IS NOT NULL AND exploration_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_side_sessions_conv ON side_question_sessions(conversation_id);
CREATE INDEX IF NOT EXISTS idx_side_sessions_task ON side_question_sessions(task_id);
CREATE INDEX IF NOT EXISTS idx_side_sessions_exp ON side_question_sessions(exploration_id);
CREATE INDEX IF NOT EXISTS idx_side_sessions_intent ON side_question_sessions(intent_id);
CREATE INDEX IF NOT EXISTS idx_side_sessions_approval ON side_question_sessions(approval_id);

CREATE TABLE IF NOT EXISTS side_question_requests (
    -- ordinal 为 rowid 别名自增;id 保持 TEXT 语义由 UNIQUE 索引承载。
    ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    session_key TEXT NOT NULL REFERENCES side_question_sessions(session_key) ON DELETE CASCADE,
    generation INTEGER NOT NULL,
    client_id TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK(status IN ('running','completed','failed','cancelled','interrupted')),
    error TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL,
    snapshot_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sequence INTEGER NOT NULL DEFAULT 0,
    usage TEXT NOT NULL DEFAULT '{}',
    context_info TEXT NOT NULL DEFAULT '{}',
    UNIQUE(session_key,generation,client_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_side_request_running ON side_question_requests(session_key) WHERE status='running';
CREATE INDEX IF NOT EXISTS idx_side_requests_history ON side_question_requests(session_key,ordinal DESC);

-- =====================================================================
-- 资产拦截规则(全局黑名单;与 §K 命令拦截独立)
-- kind 七种:exact_domain/exact_ip/exact_url、fuzzy_domain/fuzzy_ip/fuzzy_url、cidr
-- =====================================================================
CREATE TABLE IF NOT EXISTS asset_intercept_rules (
    id          INTEGER PRIMARY KEY,
    enabled     BOOLEAN NOT NULL DEFAULT 1,
    kind        TEXT NOT NULL CHECK (kind IN (
                    'exact_domain', 'exact_ip', 'exact_url',
                    'fuzzy_domain', 'fuzzy_ip', 'fuzzy_url',
                    'cidr')),
    pattern     TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    builtin     BOOLEAN NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_asset_intercept_enabled ON asset_intercept_rules(enabled);
DROP TRIGGER IF EXISTS trg_asset_intercept_rules_upd;
CREATE TRIGGER trg_asset_intercept_rules_upd BEFORE UPDATE ON asset_intercept_rules
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE asset_intercept_rules SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- 任务级资产拦截/允许规则(action: block=拦截 / allow=白名单)。
CREATE TABLE IF NOT EXISTS task_intercept_rules (
    id          INTEGER PRIMARY KEY,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    enabled     BOOLEAN NOT NULL DEFAULT 1,
    action      TEXT NOT NULL DEFAULT 'block' CHECK (action IN ('block','allow')),
    kind        TEXT NOT NULL CHECK (kind IN (
                    'exact_domain', 'exact_ip', 'exact_url',
                    'fuzzy_domain', 'fuzzy_ip', 'fuzzy_url',
                    'cidr')),
    pattern     TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_task_intercept_task ON task_intercept_rules(task_id);
DROP TRIGGER IF EXISTS trg_task_intercept_rules_upd;
CREATE TRIGGER trg_task_intercept_rules_upd BEFORE UPDATE ON task_intercept_rules
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_intercept_rules SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- =====================================================================
-- M2. 漏洞 IM 推送(三表分离:渠道/事件/投递,见上游注释)
-- =====================================================================
CREATE TABLE IF NOT EXISTS notification_channels (
    id           INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    enabled      BOOLEAN NOT NULL DEFAULT 1,
    config       TEXT NOT NULL DEFAULT '{}',
    mode         TEXT NOT NULL DEFAULT 'realtime',
    filter       TEXT NOT NULL DEFAULT '{}',
    rate_per_min INTEGER NOT NULL DEFAULT 20,
    created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DROP TRIGGER IF EXISTS trg_notification_channels_upd;
CREATE TRIGGER trg_notification_channels_upd BEFORE UPDATE ON notification_channels
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE notification_channels SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS notification_events (
    id         INTEGER PRIMARY KEY,
    kind       TEXT NOT NULL,
    finding_id INTEGER NOT NULL,
    snapshot   TEXT NOT NULL,
    fanned_out BOOLEAN NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notification_events_pending
    ON notification_events(id) WHERE NOT fanned_out;

CREATE TABLE IF NOT EXISTS notification_deliveries (
    id          INTEGER PRIMARY KEY,
    event_id    INTEGER NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
    channel_id  INTEGER NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
    state       TEXT NOT NULL DEFAULT 'pending',
    attempts    INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_error  TEXT NOT NULL DEFAULT '',
    batch_id    INTEGER,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at     TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_due
    ON notification_deliveries(next_attempt_at) WHERE state='pending';
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_history
    ON notification_deliveries(id DESC);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_batch
    ON notification_deliveries(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_channel
    ON notification_deliveries(channel_id, id DESC);

-- 漏洞合并 case(同缺陷多次观察归并,不重写 findings)。
CREATE TABLE IF NOT EXISTS finding_cases (
    id INTEGER PRIMARY KEY,
    task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    origin_task_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    reason TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT '',
    severity_reason TEXT NOT NULL DEFAULT '',
    report TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    report_version INTEGER NOT NULL DEFAULT 0,
    active BOOLEAN NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS finding_case_members (
    finding_id INTEGER PRIMARY KEY REFERENCES findings(id) ON DELETE CASCADE,
    case_id INTEGER NOT NULL REFERENCES finding_cases(id),
    joined_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_finding_case_members_case ON finding_case_members(case_id);
CREATE TABLE IF NOT EXISTS finding_case_events (
    id INTEGER PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES finding_cases(id),
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    finding_ids TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS finding_case_suggestions (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    left_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    right_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    reason TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK(left_id < right_id)
);
-- 同一对 findings 只允许一条 pending 建议(历史 superseded/rejected 行保留)。
CREATE UNIQUE INDEX IF NOT EXISTS uq_finding_case_pending_pair
    ON finding_case_suggestions(left_id, right_id) WHERE state = 'pending';
CREATE TABLE IF NOT EXISTS finding_case_suggestion_members (
    suggestion_id INTEGER NOT NULL REFERENCES finding_case_suggestions(id) ON DELETE CASCADE,
    finding_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    PRIMARY KEY (suggestion_id, finding_id)
);
CREATE INDEX IF NOT EXISTS idx_finding_case_suggestion_members_finding
    ON finding_case_suggestion_members(finding_id);
-- 锚点 finding 被删前把组重新锚到剩余最小 id(上游 plpgsql 的 SQLite 等价:
-- left/right 各用嵌套子查询求最小值;组成员仍存在,因为级联删除发生在本行删除之后)。
DROP TRIGGER IF EXISTS finding_case_suggestion_reanchor;
CREATE TRIGGER finding_case_suggestion_reanchor BEFORE DELETE ON findings FOR EACH ROW
BEGIN
    UPDATE finding_case_suggestions
    SET left_id = (SELECT MIN(m.finding_id) FROM finding_case_suggestion_members m
                   WHERE m.suggestion_id = finding_case_suggestions.id AND m.finding_id <> OLD.id),
        right_id = (SELECT MIN(m.finding_id) FROM finding_case_suggestion_members m
                    WHERE m.suggestion_id = finding_case_suggestions.id AND m.finding_id <> OLD.id
                      AND m.finding_id > (SELECT MIN(m2.finding_id) FROM finding_case_suggestion_members m2
                                          WHERE m2.suggestion_id = finding_case_suggestions.id
                                            AND m2.finding_id <> OLD.id))
    WHERE (left_id = OLD.id OR right_id = OLD.id)
      AND (SELECT MIN(m.finding_id) FROM finding_case_suggestion_members m
           WHERE m.suggestion_id = finding_case_suggestions.id AND m.finding_id <> OLD.id) IS NOT NULL
      AND (SELECT MIN(m.finding_id) FROM finding_case_suggestion_members m
           WHERE m.suggestion_id = finding_case_suggestions.id AND m.finding_id <> OLD.id
             AND m.finding_id > (SELECT MIN(m2.finding_id) FROM finding_case_suggestion_members m2
                                 WHERE m2.suggestion_id = finding_case_suggestions.id
                                   AND m2.finding_id <> OLD.id)) IS NOT NULL;
END;

-- 拒绝对偶是持久人工否决,组合并时也要查。
CREATE TABLE IF NOT EXISTS finding_case_blocks (
    left_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    right_id INTEGER NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    PRIMARY KEY(left_id,right_id), CHECK(left_id < right_id)
);
-- case 内容变化时 bump version;成员少于 2 时停用并清空(上游 finding_case_changed
-- 拆成两个触发器;identical-update 防抖省略,桌面版接受偶发多余 bump)。
DROP TRIGGER IF EXISTS finding_case_content_changed;
CREATE TRIGGER finding_case_content_changed AFTER UPDATE ON findings FOR EACH ROW
BEGIN
    UPDATE finding_cases SET version=version+1
    WHERE id = (SELECT case_id FROM finding_case_members WHERE finding_id=NEW.id);
END;
DROP TRIGGER IF EXISTS finding_case_member_deleted;
CREATE TRIGGER finding_case_member_deleted AFTER DELETE ON finding_case_members FOR EACH ROW
BEGIN
    UPDATE finding_cases SET version=version+1 WHERE id=OLD.case_id;
    INSERT INTO finding_case_events(case_id,action,actor,reason,finding_ids)
        SELECT OLD.case_id,'member_deleted','system','成员移出或删除',json_array(OLD.finding_id)
        WHERE (SELECT count(*) FROM finding_case_members WHERE case_id=OLD.case_id) < 2;
    UPDATE finding_cases SET active=false WHERE id=OLD.case_id
        AND (SELECT count(*) FROM finding_case_members WHERE case_id=OLD.case_id) < 2;
    DELETE FROM finding_case_members WHERE case_id=OLD.case_id
        AND (SELECT count(*) FROM finding_case_members WHERE case_id=OLD.case_id) < 2;
END;
CREATE TABLE IF NOT EXISTS finding_case_review_runs (
    conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    state TEXT NOT NULL DEFAULT 'queued',
    error TEXT NOT NULL DEFAULT '',
    finding_ids TEXT NOT NULL DEFAULT '[]',
    reviewed_ids TEXT NOT NULL DEFAULT '[]',
    conclusion TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_finding_case_reviews_active_task ON finding_case_review_runs(task_id) WHERE state IN ('queued','running');

CREATE TABLE IF NOT EXISTS task_schedule_history (
 id INTEGER PRIMARY KEY,
 schedule_id INTEGER NOT NULL REFERENCES task_schedules(id) ON DELETE CASCADE,
 task_id INTEGER,
 action TEXT NOT NULL,
 success BOOLEAN NOT NULL,
 message TEXT NOT NULL DEFAULT '',
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_schedule_history ON task_schedule_history(schedule_id,id DESC);

-- 任务情报(凭据/线索/敏感数据;与共享资产认证、图压缩分离)。
CREATE TABLE IF NOT EXISTS task_intelligence (
    id INTEGER PRIMARY KEY,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    node_id INTEGER REFERENCES exploration_nodes(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('credential','lead','sensitive_data')),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL CHECK (confidence IN ('observed','inferred')),
    status TEXT NOT NULL,
    asset_ids TEXT NOT NULL DEFAULT '[]',
    worker TEXT NOT NULL DEFAULT '',
    fingerprint TEXT NOT NULL,
    credential_analysis TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(task_id,kind,fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_task_intelligence_task ON task_intelligence(task_id,id DESC);
DROP TRIGGER IF EXISTS trg_task_intelligence_upd;
CREATE TRIGGER trg_task_intelligence_upd BEFORE UPDATE ON task_intelligence
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE task_intelligence SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

-- =====================================================================
-- MCP 服务端(CTF-PENTEST 对外暴露;令牌只存 SHA-256)
-- =====================================================================
CREATE TABLE IF NOT EXISTS api_tokens (
    id                 INTEGER PRIMARY KEY,
    name               TEXT NOT NULL,
    token_hash         TEXT NOT NULL UNIQUE,
    token_prefix       TEXT NOT NULL,
    scopes             TEXT NOT NULL DEFAULT '[]',
    company_ids        TEXT NOT NULL DEFAULT '[]',
    max_active_tasks   INTEGER NOT NULL DEFAULT 0,
    max_tasks_per_hour INTEGER NOT NULL DEFAULT 0,
    expires_at         TIMESTAMP,
    last_used_at       TIMESTAMP,
    revoked_at         TIMESTAMP,
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- task_id 不设外键:删除后仍计入每小时限额。
CREATE TABLE IF NOT EXISTS api_token_tasks (
    token_id   INTEGER NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
    task_id    INTEGER NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (token_id, task_id)
);
CREATE INDEX IF NOT EXISTS idx_api_token_tasks_recent ON api_token_tasks(token_id, created_at DESC);

-- token_id 不设外键:令牌删除后审计留存。
CREATE TABLE IF NOT EXISTS mcp_audit_log (
    id          INTEGER PRIMARY KEY,
    token_id    INTEGER NOT NULL,
    token_name  TEXT NOT NULL DEFAULT '',
    tool        TEXT NOT NULL,
    args        TEXT NOT NULL DEFAULT '',
    ok          BOOLEAN NOT NULL,
    result      TEXT NOT NULL DEFAULT '',
    remote_addr TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 任务级渗透测试报告:任务进入终态后自动生成(见 server/task_report.go),
-- 存储完整 Markdown 与生成状态;任务硬删时级联清理。
CREATE TABLE IF NOT EXISTS task_reports (
    task_id    INTEGER PRIMARY KEY
               REFERENCES tasks(id) ON DELETE CASCADE,
    status     TEXT NOT NULL DEFAULT 'generating',
    content    TEXT NOT NULL DEFAULT '',
    generator  TEXT NOT NULL DEFAULT '',
    error      TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 侦察工作台情报:主程序后台同步器把 sidecar 已完成的侦察 job(6 工具白名单,
-- 见 server/recon_normalize.go)归一化后按 job_id 幂等落库(见 server/recon_sync.go),
-- 供工作台目标视图、任务提示词 recon-context 注入与 get_recon_results 查询。
CREATE TABLE IF NOT EXISTS recon_records (
    id             INTEGER PRIMARY KEY,
    job_id         TEXT NOT NULL UNIQUE,
    tool_id        TEXT NOT NULL,
    target         TEXT NOT NULL,
    root_domain    TEXT NOT NULL DEFAULT '',
    params_json    TEXT NOT NULL DEFAULT '{}',
    summary_json   TEXT NOT NULL DEFAULT '{}',
    stdout_tail    TEXT NOT NULL DEFAULT '',
    job_created_at TEXT NOT NULL DEFAULT '',
    ingested_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_recon_target ON recon_records(target);
CREATE INDEX IF NOT EXISTS idx_recon_tool_time ON recon_records(tool_id, job_created_at);

-- 删除墓碑:用户删掉的侦察记录,后台同步器据此跳过同 job 的重复入库(防复活)。
CREATE TABLE IF NOT EXISTS recon_tombstones (
    job_id     TEXT PRIMARY KEY,
    deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 资产导入批次:搜索引擎/文件导入以批次为单位登记统计,支持按批次回滚
-- (只删 created_by_batch 命中且未被再触碰的行,守卫条件见 db/asset_imports.go)。
CREATE TABLE IF NOT EXISTS asset_import_batches (
    id            INTEGER PRIMARY KEY,
    batch_key     TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,               -- 显示名:引擎+查询摘要 / 文件名
    source_type   TEXT NOT NULL,               -- engine|file
    engine        TEXT,                        -- fofa|hunter|quake|shodan
    query         TEXT,
    file_name     TEXT,
    total_fetched INTEGER NOT NULL DEFAULT 0,
    imported      INTEGER NOT NULL DEFAULT 0,  -- 新建
    updated       INTEGER NOT NULL DEFAULT 0,  -- 更新已有
    failed        INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================================
-- H. 内网资产模型:网络分段 / 跳板 / 主机访问 / 可达路径
-- 见 docs/superpowers/specs/2026-12-09-phase-agents-and-internal-network-design.md §5.1
-- assets.segment_id / via_pivot_id 由 ensureAssetNetworkColumns 在同一启动迁移中
-- 补齐(新库与老库走同一条路径,避免 assets 建表时对后续表的前向引用)。
-- =====================================================================
CREATE TABLE IF NOT EXISTS network_segments (
    id             INTEGER PRIMARY KEY,
    company_id     INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    cidr           TEXT NOT NULL,
    label          TEXT NOT NULL DEFAULT '',
    layer          TEXT NOT NULL DEFAULT 'internal'
                   CHECK (layer IN ('internet','boundary','internal')),
    zone_id        INTEGER NOT NULL DEFAULT 0,
    parent_id      INTEGER REFERENCES network_segments(id) ON DELETE SET NULL,
    source_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    source         TEXT NOT NULL DEFAULT '',
    confidence     TEXT NOT NULL DEFAULT 'inferred'
                   CHECK (confidence IN ('observed','inferred')),
    evidence       TEXT NOT NULL DEFAULT '',
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_network_segment
    ON network_segments(COALESCE(company_id,0), cidr);
CREATE INDEX IF NOT EXISTS idx_network_segment_parent ON network_segments(parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_network_segment_task ON network_segments(source_task_id) WHERE source_task_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_network_segments_upd;
CREATE TRIGGER trg_network_segments_upd BEFORE UPDATE ON network_segments
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE network_segments SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS pivots (
    id                INTEGER PRIMARY KEY,
    task_id           INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    entry_asset_id    INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    kind              TEXT NOT NULL
                      CHECK (kind IN ('socks5','http','port_forward','reverse_http','tunnel')),
    listen_host       TEXT NOT NULL DEFAULT '',
    listen_port       INTEGER CHECK (listen_port BETWEEN 1 AND 65535),
    proxy_url         TEXT NOT NULL DEFAULT '',
    remote_host       TEXT NOT NULL DEFAULT '',
    remote_port       INTEGER CHECK (remote_port BETWEEN 1 AND 65535),
    target_cidr       TEXT NOT NULL DEFAULT '',
    target_segment_id INTEGER REFERENCES network_segments(id) ON DELETE SET NULL,
    status            TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active','closed','failed')),
    owner_intent_id   INTEGER,
    owner_phase       TEXT NOT NULL DEFAULT '',
    evidence          TEXT NOT NULL DEFAULT '',
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_check_at     TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pivots_task_status ON pivots(task_id, status);
CREATE INDEX IF NOT EXISTS idx_pivots_entry ON pivots(entry_asset_id) WHERE entry_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pivots_target_segment ON pivots(target_segment_id) WHERE target_segment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS host_access (
    id             INTEGER PRIMARY KEY,
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    asset_id       INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    kind           TEXT NOT NULL
                   CHECK (kind IN ('shell','ssh','rdp','smb','token','web','other')),
    privilege      TEXT NOT NULL DEFAULT ''
                   CHECK (privilege IN ('','user','admin','system','domain_admin')),
    username       TEXT NOT NULL DEFAULT '',
    credential_ref TEXT NOT NULL DEFAULT '',
    pivot_id       INTEGER REFERENCES pivots(id) ON DELETE SET NULL,
    status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','lost','closed')),
    evidence       TEXT NOT NULL DEFAULT '',
    owner_intent_id INTEGER,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_host_access
    ON host_access(task_id, asset_id, kind, COALESCE(credential_ref,''));
CREATE INDEX IF NOT EXISTS idx_host_access_task ON host_access(task_id, status);
CREATE INDEX IF NOT EXISTS idx_host_access_asset ON host_access(asset_id);
DROP TRIGGER IF EXISTS trg_host_access_upd;
CREATE TRIGGER trg_host_access_upd BEFORE UPDATE ON host_access
    FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE host_access SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS network_paths (
    id               INTEGER PRIMARY KEY,
    task_id          INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    src_kind         TEXT NOT NULL CHECK (src_kind IN ('asset','segment','pivot')),
    src_id           INTEGER NOT NULL,
    dst_kind         TEXT NOT NULL CHECK (dst_kind IN ('asset','segment','pivot')),
    dst_id           INTEGER NOT NULL,
    rel              TEXT NOT NULL CHECK (rel IN ('reaches','via','trusts')),
    pivot_id         INTEGER REFERENCES pivots(id) ON DELETE SET NULL,
    confidence       TEXT NOT NULL DEFAULT 'inferred'
                     CHECK (confidence IN ('observed','inferred')),
    evidence         TEXT NOT NULL DEFAULT '',
    created_by_phase TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_network_path
    ON network_paths(task_id, src_kind, src_id, dst_kind, dst_id, rel, COALESCE(pivot_id,0));
CREATE INDEX IF NOT EXISTS idx_network_paths_task ON network_paths(task_id);

-- =====================================================================
-- I. 资产模型 v2 迁移账本
-- 每个 phase 一行；启动迁移按 last_id 分批续跑。表结构由
-- ensureAssetModelV2 同步创建，保证老库也有。
-- =====================================================================
CREATE TABLE IF NOT EXISTS asset_model_migration (
    phase      TEXT PRIMARY KEY,
    batch      INTEGER NOT NULL DEFAULT 0,
    last_id    INTEGER NOT NULL DEFAULT 0,
    started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- =====================================================================
-- J. 资产模型 v2：七张类型明细表(共享 assets.id)
-- =====================================================================
CREATE TABLE IF NOT EXISTS asset_root_domains (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    domain           TEXT NOT NULL DEFAULT '',
    tld              TEXT NOT NULL DEFAULT '',
    icp              TEXT NOT NULL DEFAULT '',
    registrar        TEXT NOT NULL DEFAULT '',
    registrant       TEXT NOT NULL DEFAULT '',
    whois_created_at TIMESTAMP,
    whois_updated_at TIMESTAMP,
    expires_at       TIMESTAMP,
    name_servers     TEXT NOT NULL DEFAULT '[]',
    status           TEXT NOT NULL DEFAULT '',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_subdomains (
    asset_id             INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    root_domain_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    fqdn                 TEXT NOT NULL DEFAULT '',
    display_name         TEXT NOT NULL DEFAULT '',
    is_wildcard          INTEGER NOT NULL DEFAULT 0,
    is_cdn               INTEGER NOT NULL DEFAULT 0,
    cdn_provider         TEXT NOT NULL DEFAULT '',
    status               TEXT NOT NULL DEFAULT '',
    lifecycle_status     TEXT NOT NULL DEFAULT 'active',
    http_alive           INTEGER,
    last_resolved_at     TIMESTAMP,
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_ips (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    ip               TEXT NOT NULL DEFAULT '',
    version          INTEGER NOT NULL DEFAULT 4,
    segment_id       INTEGER REFERENCES network_segments(id) ON DELETE SET NULL,
    zone_id          INTEGER NOT NULL DEFAULT 0,
    c_segment        TEXT NOT NULL DEFAULT '',
    reverse_dns      TEXT NOT NULL DEFAULT '',
    asn              TEXT NOT NULL DEFAULT '',
    asn_org          TEXT NOT NULL DEFAULT '',
    isp              TEXT NOT NULL DEFAULT '',
    country          TEXT NOT NULL DEFAULT '',
    province         TEXT NOT NULL DEFAULT '',
    city             TEXT NOT NULL DEFAULT '',
    is_public        INTEGER,
    is_cdn           INTEGER NOT NULL DEFAULT 0,
    cdn_provider     TEXT NOT NULL DEFAULT '',
    is_cloud         INTEGER NOT NULL DEFAULT 0,
    cloud_provider   TEXT NOT NULL DEFAULT '',
    os               TEXT NOT NULL DEFAULT '',
    banner           TEXT NOT NULL DEFAULT '',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_services (
    asset_id         INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    ip_asset_id      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    port             INTEGER NOT NULL DEFAULT 0,
    protocol         TEXT NOT NULL DEFAULT 'tcp',
    state            TEXT NOT NULL DEFAULT 'open',
    service_type     TEXT NOT NULL DEFAULT 'other',
    service_name     TEXT NOT NULL DEFAULT '',
    product          TEXT NOT NULL DEFAULT '',
    version          TEXT NOT NULL DEFAULT '',
    banner           TEXT NOT NULL DEFAULT '',
    tls              INTEGER NOT NULL DEFAULT 0,
    cert_id          INTEGER NOT NULL DEFAULT 0,
    cpe              TEXT NOT NULL DEFAULT '',
    os_hint          TEXT NOT NULL DEFAULT '',
    fingerprints     TEXT NOT NULL DEFAULT '{}',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    last_scanned_at  TIMESTAMP,
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_web_pages (
    asset_id          INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    service_asset_id  INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    url               TEXT NOT NULL DEFAULT '',
    url_hash          TEXT NOT NULL DEFAULT '',
    scheme            TEXT NOT NULL DEFAULT '',
    host              TEXT NOT NULL DEFAULT '',
    port              INTEGER NOT NULL DEFAULT 0,
    path              TEXT NOT NULL DEFAULT '',
    query             TEXT NOT NULL DEFAULT '',
    status_code       INTEGER,
    content_type      TEXT NOT NULL DEFAULT '',
    title             TEXT NOT NULL DEFAULT '',
    content_length    INTEGER,
    body_hash         TEXT NOT NULL DEFAULT '',
    response_time_ms  INTEGER,
    favicon_mmh3      TEXT NOT NULL DEFAULT '',
    screenshot_ref    TEXT NOT NULL DEFAULT '',
    technologies      TEXT NOT NULL DEFAULT '[]',
    headers           TEXT NOT NULL DEFAULT '{}',
    is_login          INTEGER NOT NULL DEFAULT 0,
    has_form          INTEGER NOT NULL DEFAULT 0,
    lifecycle_status  TEXT NOT NULL DEFAULT 'active',
    last_status_at    TIMESTAMP,
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_apis (
    asset_id              INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    service_asset_id      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    page_asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    method                TEXT NOT NULL DEFAULT '',
    scheme                TEXT NOT NULL DEFAULT '',
    host                  TEXT NOT NULL DEFAULT '',
    port                  INTEGER NOT NULL DEFAULT 0,
    url                   TEXT NOT NULL DEFAULT '',
    path_template         TEXT NOT NULL DEFAULT '',
    path_sample           TEXT NOT NULL DEFAULT '',
    request_content_type  TEXT NOT NULL DEFAULT '',
    response_content_type TEXT NOT NULL DEFAULT '',
    status_code           INTEGER,
    content_length        INTEGER,
    auth_required         INTEGER,
    auth_type             TEXT NOT NULL DEFAULT '',
    params                TEXT NOT NULL DEFAULT '[]',
    request_schema        TEXT NOT NULL DEFAULT '',
    response_schema       TEXT NOT NULL DEFAULT '',
    examples              TEXT NOT NULL DEFAULT '{}',
    doc_url               TEXT NOT NULL DEFAULT '',
    lifecycle_status      TEXT NOT NULL DEFAULT 'active',
    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_apps (
    asset_id    INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    bundle_id   TEXT NOT NULL DEFAULT '',
    app_name    TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    app_icp     TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_asset_root_domains_domain ON asset_root_domains(domain);
CREATE INDEX IF NOT EXISTS idx_asset_subdomains_root ON asset_subdomains(root_domain_asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_ips_ip ON asset_ips(ip);
CREATE INDEX IF NOT EXISTS idx_asset_ips_segment ON asset_ips(segment_id) WHERE segment_id IS NOT NULL AND segment_id <> 0;
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_services_endpoint
    ON asset_services(ip_asset_id, port, protocol)
    WHERE ip_asset_id IS NOT NULL AND port > 0;
CREATE INDEX IF NOT EXISTS idx_asset_services_name ON asset_services(service_name);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_web_pages_hash ON asset_web_pages(url_hash) WHERE url_hash <> '';
CREATE INDEX IF NOT EXISTS idx_asset_web_pages_host ON asset_web_pages(host);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_apis_endpoint
    ON asset_apis(host, port, method, path_template)
    WHERE path_template <> '';
CREATE INDEX IF NOT EXISTS idx_asset_apis_host ON asset_apis(host);
CREATE INDEX IF NOT EXISTS idx_asset_apps_name ON asset_apps(app_name);
-- 搜索视图：旧 Asset DTO 形状（SELECT *）；过渡 JSON 列仍保留，AI/导入代码继续写入。
CREATE VIEW IF NOT EXISTS v_asset_search AS SELECT * FROM assets;

-- assets 新列的索引只由 ensureAssetModelV2 在补列后创建:
-- 老库 applySchema 时 assets 还没有 detail_kind/online_status/network_position,
-- 在这里建条件索引会让启动直接报 "no such column"。与 ensureAssetImportColumns 同一规则。

-- =====================================================================
-- K. 资产模型 v2：状态/分类/标签/DNS/TLS/网络域
-- =====================================================================
CREATE TABLE IF NOT EXISTS network_zones (
    id               INTEGER PRIMARY KEY,
    company_id       INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    name             TEXT NOT NULL DEFAULT '',
    zone_type        TEXT NOT NULL DEFAULT 'other',
    network_position TEXT NOT NULL DEFAULT 'unknown',
    env              TEXT NOT NULL DEFAULT 'unknown',
    risk_level       INTEGER NOT NULL DEFAULT 3,
    description      TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_status (
    asset_id             INTEGER PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    online_status        TEXT NOT NULL DEFAULT 'unknown',
    activity_level       TEXT NOT NULL DEFAULT 'unknown',
    activity_score       REAL NOT NULL DEFAULT 0,
    activity_window_days INTEGER NOT NULL DEFAULT 30,
    check_method         TEXT NOT NULL DEFAULT '',
    response_time_ms     INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_online_at       TIMESTAMP,
    last_offline_at      TIMESTAMP,
    last_checked_at      TIMESTAMP,
    detail               TEXT NOT NULL DEFAULT '{}',
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_status_events (
    id         INTEGER PRIMARY KEY,
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL DEFAULT '',
    old_value  TEXT NOT NULL DEFAULT '{}',
    new_value  TEXT NOT NULL DEFAULT '{}',
    source     TEXT NOT NULL DEFAULT '',
    checked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    detail     TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_categories (
    id            INTEGER PRIMARY KEY,
    company_id    INTEGER REFERENCES companies(id) ON DELETE CASCADE,
    parent_id     INTEGER REFERENCES asset_categories(id) ON DELETE SET NULL,
    code          TEXT NOT NULL DEFAULT '',
    name          TEXT NOT NULL DEFAULT '',
    category_type TEXT NOT NULL DEFAULT 'business_system',
    description   TEXT NOT NULL DEFAULT '',
    sort_order    INTEGER NOT NULL DEFAULT 0,
    enabled       INTEGER NOT NULL DEFAULT 1,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_category_links (
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES asset_categories(id) ON DELETE CASCADE,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, category_id)
);
CREATE TABLE IF NOT EXISTS asset_category_suggestions (
    id          INTEGER PRIMARY KEY,
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES asset_categories(id) ON DELETE CASCADE,
    confidence  REAL NOT NULL DEFAULT 0,
    reason      TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT 'ai',
    status      TEXT NOT NULL DEFAULT 'pending',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_tags (
    id          INTEGER PRIMARY KEY,
    company_id  INTEGER REFERENCES companies(id) ON DELETE CASCADE,
    name        TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT 'custom',
    color       TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_tag_links (
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    tag_id     INTEGER NOT NULL REFERENCES asset_tags(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, tag_id)
);
CREATE TABLE IF NOT EXISTS asset_dns_records (
    id                   INTEGER PRIMARY KEY,
    asset_id             INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    record_type          TEXT NOT NULL DEFAULT '',
    value                TEXT NOT NULL DEFAULT '',
    priority             INTEGER NOT NULL DEFAULT 0,
    ttl                  INTEGER NOT NULL DEFAULT 0,
    resolved_ip_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    source               TEXT NOT NULL DEFAULT '',
    is_current           INTEGER NOT NULL DEFAULT 1,
    first_seen           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_tls_certificates (
    id         INTEGER PRIMARY KEY,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    sha256     TEXT NOT NULL DEFAULT '',
    subject    TEXT NOT NULL DEFAULT '',
    issuer     TEXT NOT NULL DEFAULT '',
    serial     TEXT NOT NULL DEFAULT '',
    san        TEXT NOT NULL DEFAULT '[]',
    not_before TIMESTAMP,
    not_after  TIMESTAMP,
    raw        TEXT NOT NULL DEFAULT '{}',
    first_seen TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_tls_links (
    asset_id   INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    cert_id    INTEGER NOT NULL REFERENCES asset_tls_certificates(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'served',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (asset_id, cert_id, role)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_network_zones_company_name
    ON network_zones(COALESCE(company_id,0), name) WHERE name <> '';
CREATE INDEX IF NOT EXISTS idx_asset_status_online ON asset_status(online_status);
CREATE INDEX IF NOT EXISTS idx_asset_status_checked ON asset_status(last_checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_status_events_asset ON asset_status_events(asset_id, checked_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_categories_company_code
    ON asset_categories(COALESCE(company_id,0), code) WHERE code <> '';
CREATE INDEX IF NOT EXISTS idx_asset_categories_parent ON asset_categories(parent_id);
CREATE INDEX IF NOT EXISTS idx_asset_category_links_category ON asset_category_links(category_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_category_suggestions_pending
    ON asset_category_suggestions(asset_id, category_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_asset_category_suggestions_asset
    ON asset_category_suggestions(asset_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tags_company_category_name
    ON asset_tags(COALESCE(company_id,0), category, name) WHERE name <> '';
CREATE INDEX IF NOT EXISTS idx_asset_tag_links_tag ON asset_tag_links(tag_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_dns_current
    ON asset_dns_records(asset_id, record_type, value, priority) WHERE is_current = 1;
CREATE INDEX IF NOT EXISTS idx_asset_dns_asset ON asset_dns_records(asset_id, record_type);
CREATE INDEX IF NOT EXISTS idx_asset_dns_resolved ON asset_dns_records(resolved_ip_asset_id)
    WHERE resolved_ip_asset_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_tls_company_sha
    ON asset_tls_certificates(COALESCE(company_id,0), sha256) WHERE sha256 <> '';
CREATE INDEX IF NOT EXISTS idx_asset_tls_not_after ON asset_tls_certificates(not_after);
CREATE INDEX IF NOT EXISTS idx_asset_tls_links_cert ON asset_tls_links(cert_id);

-- =====================================================================
-- L. 资产模型 v2：凭据/路径/权限/据点/时间线/情报/关系/变更
-- =====================================================================
CREATE TABLE IF NOT EXISTS asset_credentials (
    id                 INTEGER PRIMARY KEY,
    company_id         INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    first_task_id      INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    credential_type    TEXT NOT NULL DEFAULT 'password',
    account            TEXT NOT NULL DEFAULT '',
    domain             TEXT NOT NULL DEFAULT '',
    secret_value       TEXT NOT NULL DEFAULT '',
    secret_extra       TEXT NOT NULL DEFAULT '{}',
    secret_fingerprint TEXT NOT NULL DEFAULT '',
    storage_mode       TEXT NOT NULL DEFAULT 'plaintext',
    target_asset_id    INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    source             TEXT NOT NULL DEFAULT '',
    source_asset_id    INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    status             TEXT NOT NULL DEFAULT 'unknown',
    first_seen_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_verified_at   TIMESTAMP,
    notes              TEXT NOT NULL DEFAULT '',
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    deleted_at         TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_access_paths (
    id                      INTEGER PRIMARY KEY,
    company_id              INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id                 INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    parent_path_id          INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    name                    TEXT NOT NULL DEFAULT '',
    path_type               TEXT NOT NULL DEFAULT 'other'
                            CHECK (path_type IN ('vpn','exposed_service','web_shell','reverse_shell','tunnel','proxy','credential_reuse','phishing','supply_chain','physical','other')),
    direction               TEXT NOT NULL DEFAULT 'external_to_internal'
                            CHECK (direction IN ('external_to_internal','internal_to_internal','internal_to_external','other')),
    entry_asset_id          INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    entry_zone_id           INTEGER NOT NULL DEFAULT 0,
    target_asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_zone_id          INTEGER NOT NULL DEFAULT 0,
    source_network_position TEXT NOT NULL DEFAULT 'unknown',
    target_network_position TEXT NOT NULL DEFAULT 'unknown',
    status                  TEXT NOT NULL DEFAULT 'planned'
                            CHECK (status IN ('planned','testing','available','in_use','unstable','failed','expired','closed')),
    availability            TEXT NOT NULL DEFAULT 'unknown'
                            CHECK (availability IN ('available','unavailable','unknown')),
    last_verified_at        TIMESTAMP,
    last_success_at         TIMESTAMP,
    last_failure_at         TIMESTAMP,
    failure_reason          TEXT NOT NULL DEFAULT '',
    success_count           INTEGER NOT NULL DEFAULT 0,
    failure_count           INTEGER NOT NULL DEFAULT 0,
    credential_id           INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    vulnerability_id        INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    pivot_id                INTEGER REFERENCES pivots(id) ON DELETE SET NULL,
    first_used_at           TIMESTAMP,
    last_used_at            TIMESTAMP,
    evidence                TEXT NOT NULL DEFAULT '{}',
    notes                   TEXT NOT NULL DEFAULT '',
    created_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at              TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_access_path_events (
    id             INTEGER PRIMARY KEY,
    access_path_id INTEGER NOT NULL REFERENCES asset_access_paths(id) ON DELETE CASCADE,
    task_id        INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    event_type     TEXT NOT NULL DEFAULT '',
    old_value      TEXT NOT NULL DEFAULT '{}',
    new_value      TEXT NOT NULL DEFAULT '{}',
    reason         TEXT NOT NULL DEFAULT '',
    source         TEXT NOT NULL DEFAULT '',
    changed_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    detail         TEXT NOT NULL DEFAULT '{}',
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_credential_usages (
    id               INTEGER PRIMARY KEY,
    company_id       INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id          INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    credential_id    INTEGER NOT NULL REFERENCES asset_credentials(id) ON DELETE CASCADE,
    asset_id         INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    service_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    use_method       TEXT NOT NULL DEFAULT 'login',
    result           TEXT NOT NULL DEFAULT 'unknown',
    used_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    notes            TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS asset_privileges (
    id                            INTEGER PRIMARY KEY,
    company_id                    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id                       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    credential_id                 INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    asset_id                      INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_scope                  TEXT NOT NULL DEFAULT 'host',
    domain_name                   TEXT NOT NULL DEFAULT '',
    account                       TEXT NOT NULL DEFAULT '',
    privilege_level               TEXT NOT NULL DEFAULT 'user',
    access_method                 TEXT NOT NULL DEFAULT '',
    obtained_via_finding_id       INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    obtained_via_access_path_id   INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    status                        TEXT NOT NULL DEFAULT 'active',
    obtained_at                   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_verified_at              TIMESTAMP,
    expires_at                    TIMESTAMP,
    evidence                      TEXT NOT NULL DEFAULT '{}',
    notes                         TEXT NOT NULL DEFAULT '',
    created_at                    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at                    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_footholds (
    id              INTEGER PRIMARY KEY,
    company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    privilege_id    INTEGER REFERENCES asset_privileges(id) ON DELETE SET NULL,
    asset_id        INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    mechanism       TEXT NOT NULL DEFAULT 'other',
    name            TEXT NOT NULL DEFAULT '',
    location        TEXT NOT NULL DEFAULT '',
    payload_ref     TEXT NOT NULL DEFAULT '',
    payload_sha256  TEXT NOT NULL DEFAULT '',
    details         TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'active',
    installed_at    TIMESTAMP,
    last_checkin_at TIMESTAMP,
    removed_at      TIMESTAMP,
    cleanup_steps   TEXT NOT NULL DEFAULT '',
    evidence        TEXT NOT NULL DEFAULT '{}',
    notes           TEXT NOT NULL DEFAULT '',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_attack_steps (
    id              INTEGER PRIMARY KEY,
    company_id      INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    step_no         INTEGER NOT NULL DEFAULT 0,
    step_type       TEXT NOT NULL DEFAULT 'other'
                    CHECK (step_type IN ('recon','initial_access','cross_domain','lateral_move','privilege_escalation','persistence','collection','cleanup','other')),
    title           TEXT NOT NULL DEFAULT '',
    description     TEXT NOT NULL DEFAULT '',
    source_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    target_asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    finding_id      INTEGER REFERENCES findings(id) ON DELETE SET NULL,
    access_path_id  INTEGER REFERENCES asset_access_paths(id) ON DELETE SET NULL,
    credential_id   INTEGER REFERENCES asset_credentials(id) ON DELETE SET NULL,
    privilege_id    INTEGER REFERENCES asset_privileges(id) ON DELETE SET NULL,
    foothold_id     INTEGER REFERENCES asset_footholds(id) ON DELETE SET NULL,
    occurred_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    evidence        TEXT NOT NULL DEFAULT '{}',
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_intel_items (
    id                INTEGER PRIMARY KEY,
    company_id        INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id           INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    intel_type        TEXT NOT NULL DEFAULT 'other',
    title             TEXT NOT NULL DEFAULT '',
    value             TEXT NOT NULL DEFAULT '',
    normalized_value  TEXT NOT NULL DEFAULT '',
    attributes        TEXT NOT NULL DEFAULT '{}',
    source            TEXT NOT NULL DEFAULT '',
    source_url        TEXT NOT NULL DEFAULT '',
    confidence        REAL NOT NULL DEFAULT 1,
    sensitivity       TEXT NOT NULL DEFAULT 'medium',
    related_asset_id  INTEGER REFERENCES assets(id) ON DELETE SET NULL,
    status            TEXT NOT NULL DEFAULT 'new',
    collected_at      TIMESTAMP,
    sources           TEXT NOT NULL DEFAULT '[]',
    created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_relations (
    id            INTEGER PRIMARY KEY,
    company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    src_asset_id  INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    dst_asset_id  INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL DEFAULT '',
    confidence    REAL NOT NULL DEFAULT 1,
    source        TEXT NOT NULL DEFAULT '',
    metadata      TEXT NOT NULL DEFAULT '{}',
    is_current    INTEGER NOT NULL DEFAULT 1,
    first_seen    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS asset_change_events (
    id          INTEGER PRIMARY KEY,
    company_id  INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    asset_id    INTEGER NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    change_type TEXT NOT NULL DEFAULT '',
    field_name  TEXT NOT NULL DEFAULT '',
    old_value   TEXT NOT NULL DEFAULT '',
    new_value   TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '',
    occurred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_asset_credentials_company_account ON asset_credentials(company_id, account);
CREATE INDEX IF NOT EXISTS idx_asset_credentials_first_task ON asset_credentials(first_task_id) WHERE first_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_credentials_fingerprint ON asset_credentials(company_id, secret_fingerprint) WHERE secret_fingerprint <> '';
CREATE INDEX IF NOT EXISTS idx_asset_credentials_target ON asset_credentials(target_asset_id) WHERE target_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_access_paths_task_status ON asset_access_paths(task_id, status);
CREATE INDEX IF NOT EXISTS idx_asset_access_paths_target ON asset_access_paths(target_asset_id) WHERE target_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_access_paths_entry ON asset_access_paths(entry_asset_id) WHERE entry_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_access_paths_parent ON asset_access_paths(parent_path_id) WHERE parent_path_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_access_path_events_path ON asset_access_path_events(access_path_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_access_path_events_task ON asset_access_path_events(task_id, changed_at DESC) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_cred ON asset_credential_usages(credential_id, used_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_task ON asset_credential_usages(task_id, used_at DESC) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_credential_usages_asset ON asset_credential_usages(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_privileges_task_status ON asset_privileges(task_id, status);
CREATE INDEX IF NOT EXISTS idx_asset_privileges_asset ON asset_privileges(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_privileges_credential ON asset_privileges(credential_id) WHERE credential_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_footholds_task_status ON asset_footholds(task_id, status);
CREATE INDEX IF NOT EXISTS idx_asset_footholds_asset ON asset_footholds(asset_id) WHERE asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_footholds_mechanism ON asset_footholds(mechanism);
CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_task_time ON asset_attack_steps(task_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_task_no ON asset_attack_steps(task_id, step_no);
CREATE INDEX IF NOT EXISTS idx_asset_attack_steps_target ON asset_attack_steps(target_asset_id) WHERE target_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_intel_company_type ON asset_intel_items(company_id, intel_type);
CREATE INDEX IF NOT EXISTS idx_asset_intel_task ON asset_intel_items(task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_intel_value ON asset_intel_items(company_id, normalized_value) WHERE normalized_value <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_relations_current
    ON asset_relations(COALESCE(company_id,0), src_asset_id, dst_asset_id, relation_type)
    WHERE is_current = 1;
CREATE INDEX IF NOT EXISTS idx_asset_relations_src ON asset_relations(src_asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_relations_dst ON asset_relations(dst_asset_id);
CREATE INDEX IF NOT EXISTS idx_asset_change_events_company_time ON asset_change_events(company_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_change_events_asset_time ON asset_change_events(asset_id, occurred_at DESC);
