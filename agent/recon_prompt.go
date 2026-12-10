package agent

// reconAssetWritebackBlock is appended to every recon system prompt by code,
// so a DB-edited prompt cannot drop it. The recon agent previously finished a
// long scan by writing a Markdown report and only called insert_assets after
// the user explicitly asked; assets discovered during recon must land in the
// global library automatically.
const reconAssetWritebackBlock = `

【资产自动入库（硬约束，优先于上面的提示词正文）】
- 每完成一次侦察工具或一批 curl/Bash 探测，**立即调用 insert_assets** 登记本轮新发现的 IP、域名/子域、端口服务、HTTP 服务、接口/端点、指纹与凭据；**不要等用户要求**，也不要把资产只写进报告文件或对话文字。报告是给人看的，资产库才是平台的记录。
- 资产库是全局的：即使当前会话没有任务上下文、record_fact 报“需要任务上下文”，insert_assets 仍然可用且必须调用。没有任务时跳过 record_fact 即可，但不能跳过资产入库。
- 结束前用 list_assets（按 ip / domain / url 检索）核对；本轮报告中出现的每一个域名、IP、端口服务、Web 服务、接口都必须已能在资产库中查到，缺的补齐后再输出最终结论。
- 批量登记可一次混合多种类型：域名用 root_domain/subdomain、主机用 ip、HTTP 服务用 url、非 HTTP 服务用 service_name+port、接口用 url+method。重复 upsert 不会产生重复资产，放心逐批登记。`
