// stats.go —— 流量聚合统计。
//
// 统计与列表共用 pageWhere，保证「统计」视图与当前筛选/任务 scope 完全一致。
// 所有聚合在 SQLite 内完成，覆盖全部匹配行，不受分页影响。
package traffic

// statsAddressLimit caps the per-host table; Summary.Hosts still reports the
// full distinct-host count so the UI can say "showing top N of M".
const statsAddressLimit = 500

// Stats is the aggregate view of the exchanges matching a PageQuery.
// Bytes are request+response body bytes (not wire bytes); Requests is the HTTP
// request count (one per exchange), not network-layer packet count.
type Stats struct {
	Count           int64          `json:"count"`
	Hosts           int64          `json:"hosts"`
	Endpoints       int64          `json:"endpoints"`
	FirstTS         int64          `json:"first_ts"`
	LastTS          int64          `json:"last_ts"`
	DurationSeconds int64          `json:"duration_seconds"`
	ReqBytes        int64          `json:"req_bytes"`
	RespBytes       int64          `json:"resp_bytes"`
	TotalBytes      int64          `json:"total_bytes"`
	Protocols       []ProtocolStat `json:"protocols"`
	Methods         []MethodStat   `json:"methods"`
	Addresses       []AddressStat  `json:"addresses"`
	AddressTotal    int64          `json:"address_total"`
}

// ProtocolStat is one URL scheme (http/https) slice.
type ProtocolStat struct {
	Name     string `json:"name"`
	Requests int64  `json:"requests"`
	Bytes    int64  `json:"bytes"`
}

// MethodStat is one HTTP method slice.
type MethodStat struct {
	Name     string `json:"name"`
	Requests int64  `json:"requests"`
}

// AddressStat is one host's aggregate (IP literal or domain as captured).
type AddressStat struct {
	Host      string `json:"host"`
	Requests  int64  `json:"requests"`
	Bytes     int64  `json:"bytes"`
	Endpoints int64  `json:"endpoints"`
	LastTS    int64  `json:"last_ts"`
}

// ZeroStats is the empty aggregate with non-nil slices, so JSON always shows []
// rather than null when there is no traffic or no task scope.
func ZeroStats() Stats {
	return Stats{
		Protocols: make([]ProtocolStat, 0),
		Methods:   make([]MethodStat, 0),
		Addresses: make([]AddressStat, 0),
	}
}

// Stats aggregates the exchanges matching f. It never returns nil slices, so
// the API always marshals [] rather than null.
func (t *Traffic) Stats(f PageQuery) (Stats, error) {
	s := ZeroStats()
	where, args := t.pageWhere(f)

	row := t.db.QueryRow(`SELECT
	  COUNT(*),
	  COUNT(DISTINCT host),
	  COUNT(DISTINCT COALESCE(host,'') || ' ' || COALESCE(url_template,'')),
	  COALESCE(MIN(ts),0),
	  COALESCE(MAX(ts),0),
	  COALESCE(SUM(req_len),0),
	  COALESCE(SUM(resp_len),0)
	FROM exchanges`+where, args...)
	if err := row.Scan(&s.Count, &s.Hosts, &s.Endpoints, &s.FirstTS, &s.LastTS, &s.ReqBytes, &s.RespBytes); err != nil {
		return s, err
	}
	s.TotalBytes = s.ReqBytes + s.RespBytes
	if s.LastTS > s.FirstTS {
		s.DurationSeconds = s.LastTS - s.FirstTS
	}
	s.AddressTotal = s.Hosts

	if err := t.statsProtocols(&s, where, args); err != nil {
		return s, err
	}
	if err := t.statsMethods(&s, where, args); err != nil {
		return s, err
	}
	if err := t.statsAddresses(&s, where, args); err != nil {
		return s, err
	}
	return s, nil
}

func (t *Traffic) statsProtocols(s *Stats, where string, args []any) error {
	rows, err := t.db.Query(`SELECT
	  CASE WHEN url LIKE 'https://%' THEN 'https' ELSE 'http' END AS proto,
	  COUNT(*),
	  COALESCE(SUM(req_len+resp_len),0)
	FROM exchanges`+where+` GROUP BY proto ORDER BY 2 DESC, proto ASC`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var p ProtocolStat
		if err := rows.Scan(&p.Name, &p.Requests, &p.Bytes); err != nil {
			return err
		}
		s.Protocols = append(s.Protocols, p)
	}
	return rows.Err()
}

func (t *Traffic) statsMethods(s *Stats, where string, args []any) error {
	rows, err := t.db.Query(`SELECT method, COUNT(*) FROM exchanges`+where+` GROUP BY method ORDER BY 2 DESC, method ASC`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var m MethodStat
		if err := rows.Scan(&m.Name, &m.Requests); err != nil {
			return err
		}
		s.Methods = append(s.Methods, m)
	}
	return rows.Err()
}

func (t *Traffic) statsAddresses(s *Stats, where string, args []any) error {
	qargs := append(append([]any{}, args...), statsAddressLimit)
	rows, err := t.db.Query(`SELECT
	  host,
	  COUNT(*),
	  COALESCE(SUM(req_len+resp_len),0),
	  COUNT(DISTINCT url_template),
	  COALESCE(MAX(ts),0)
	FROM exchanges`+where+` GROUP BY host ORDER BY 3 DESC, host ASC LIMIT ?`, qargs...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var a AddressStat
		if err := rows.Scan(&a.Host, &a.Requests, &a.Bytes, &a.Endpoints, &a.LastTS); err != nil {
			return err
		}
		s.Addresses = append(s.Addresses, a)
	}
	return rows.Err()
}
