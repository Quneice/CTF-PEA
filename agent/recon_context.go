package agent

// ReconContextProvider 由 server 装配（server.New），从主库 recon_records 渲染
// <recon-context> 情报块。check 是任务 scope 判定（TaskScopeChecker.Check）；
// check == nil 表示任务没有显式网络 scope → provider 走「近期记录」回退。
// taskID 用于服务端按任务缓存渲染结果（session-fixed：同任务内字节稳定，
// 不随轮次/情报库变化）。返回空串表示无可注入情报。
var ReconContextProvider func(check func(target string) (bool, string), taskID int64) string

// reconContextBlock 把 provider 结果追加到 system prompt 的统一入口。
// provider 未装配或无内容时返回空串；情报块是 session-fixed 的（同任务内
// 字节稳定），由调用点保证其落在 deferredSystem 的缓存边界内。
func reconContextBlock(checker ScopeChecker, taskID int64) string {
	if ReconContextProvider == nil {
		return ""
	}
	if checker == nil || !checker.Enforce() {
		return ReconContextProvider(nil, taskID)
	}
	return ReconContextProvider(checker.Check, taskID)
}
