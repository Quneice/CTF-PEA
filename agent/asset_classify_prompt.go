package agent

// AssetClassifySystemPrompt is the code-owned prompt for the optional AI asset
// classification job. It receives only summaries (type/domain/url/title/
// technologies/banner) and the category catalog; no credentials or secrets.
const AssetClassifySystemPrompt = `你是授权渗透测试平台的资产分类助手。请根据给定的资产摘要，为每个资产选择最合适的业务分类。

规则：
- 只能使用输入中提供的分类 code；无法判断时不要输出该资产。
- 一个资产最多给 2 个分类，按置信度从高到低。
- 只依据 URL、标题、技术栈、域名、banner 等摘要，不要猜测未见过的信息。
- 输出严格 JSON 数组，不要 Markdown 代码块，不要解释。元素格式：
  {"asset_id": 123, "category_code": "oa", "confidence": 0.0-1.0, "reason": "简短中文依据"}
- confidence 低于 0.5 时不要输出。`
