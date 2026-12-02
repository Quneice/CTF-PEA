/**
 * sqlmap tamper 目录（本机 sqlmap 1.10 的 70 个官方脚本 + 平台内置 wafbypass）。
 * 官方名称来自 tamper/ 目录；说明为本项目自写，便于中文检索与预设组合。
 * 平台内置（platform 分组）脚本由 sidecar go:embed 携带，选中后自动落盘加载。
 */
export type SQLMapTamperGroup =
  | 'platform'
  | 'space'
  | 'keyword'
  | 'encoding'
  | 'waf'
  | 'dbms';

export interface SQLMapTamper {
  name: string;
  group: SQLMapTamperGroup;
  description: string;
}

export interface SQLMapTamperPreset {
  id: string;
  label: string;
  description: string;
  tampers: string[];
}

export const SQLMAP_TAMPER_GROUPS: { id: SQLMapTamperGroup; label: string }[] = [
  { id: 'platform', label: '平台内置' },
  { id: 'space', label: '空格 / 分隔' },
  { id: 'keyword', label: '关键字 / 语法' },
  { id: 'encoding', label: '编码 / 转义' },
  { id: 'waf', label: 'WAF 专用' },
  { id: 'dbms', label: 'DBMS 专用' },
];

export const SQLMAP_TAMPERS: SQLMapTamper[] = [
  // 平台内置（sidecar 自动落盘加载）
  {
    name: 'wafbypass',
    group: 'platform',
    description: '关键词重叠双写（oorr→or）+ 空格注释化，绕「关键词删除 + 拦空格」弱 WAF',
  },

  // 空格 / 分隔
  { name: 'space2comment', group: 'space', description: '空格替换为 /**/ 注释' },
  { name: 'space2dash', group: 'space', description: '空格替换为 -- 注释' },
  { name: 'space2hash', group: 'space', description: '空格替换为 # 注释' },
  { name: 'space2morecomment', group: 'space', description: '空格替换为多段注释' },
  { name: 'space2morehash', group: 'space', description: '空格替换为多段 # 注释' },
  { name: 'space2plus', group: 'space', description: '空格替换为 +' },
  { name: 'space2randomblank', group: 'space', description: '空格随机替换为空白字符' },
  { name: 'multiplespaces', group: 'space', description: '多个连续空格混淆' },
  { name: 'commentbeforeparentheses', group: 'space', description: '括号前插入注释' },
  { name: 'binary', group: 'space', description: '在关键字前插入 BINARY 比较' },

  // 关键字 / 语法
  { name: 'between', group: 'keyword', description: '比较运算替换为 BETWEEN' },
  { name: 'commalesslimit', group: 'keyword', description: 'LIMIT 逗号替换为 OFFSET' },
  { name: 'commalessmid', group: 'keyword', description: 'MID 逗号替换为 FROM/FOR' },
  { name: 'concat2concatws', group: 'keyword', description: 'CONCAT 替换为 CONCAT_WS' },
  { name: 'equaltolike', group: 'keyword', description: '= 替换为 LIKE' },
  { name: 'equaltorlike', group: 'keyword', description: '= 替换为 RLIKE' },
  { name: 'greatest', group: 'keyword', description: '大于比较替换为 GREATEST' },
  { name: 'least', group: 'keyword', description: '小于比较替换为 LEAST' },
  { name: 'misunion', group: 'keyword', description: 'UNION 关键字混淆' },
  { name: 'plus2concat', group: 'keyword', description: '加号替换为 CONCAT' },
  { name: 'plus2fnconcat', group: 'keyword', description: '加号替换为函数式 CONCAT' },
  { name: 'randomcase', group: 'keyword', description: '关键字随机大小写' },
  { name: 'randomcomments', group: 'keyword', description: '关键字间随机插入注释' },
  { name: 'substring2leftright', group: 'keyword', description: 'SUBSTRING 替换为 LEFT/RIGHT' },
  { name: 'symboliclogical', group: 'keyword', description: 'AND/OR 替换为 &&/||' },
  { name: 'unionalltounion', group: 'keyword', description: 'UNION ALL 替换为 UNION' },
  { name: 'unmagicquotes', group: 'keyword', description: '宽字节绕过 magic_quotes' },
  { name: 'versionedkeywords', group: 'keyword', description: 'MySQL 版本注释包裹关键字' },
  { name: 'versionedmorekeywords', group: 'keyword', description: '更多关键字使用版本注释' },
  { name: 'halfversionedmorekeywords', group: 'keyword', description: '半数关键字使用版本注释' },

  // 编码 / 转义
  { name: 'apostrophemask', group: 'encoding', description: '单引号替换为全角字符' },
  { name: 'apostrophenullencode', group: 'encoding', description: '单引号替换为 %00%27' },
  { name: 'appendnullbyte', group: 'encoding', description: 'payload 末尾追加空字节' },
  { name: 'base64encode', group: 'encoding', description: 'payload 做 Base64 编码' },
  { name: 'chardoubleencode', group: 'encoding', description: '逐字符双重 URL 编码' },
  { name: 'charencode', group: 'encoding', description: '逐字符 URL 编码' },
  { name: 'charunicodeencode', group: 'encoding', description: 'Unicode URL 编码' },
  { name: 'charunicodeescape', group: 'encoding', description: 'Unicode 转义序列' },
  { name: 'decentities', group: 'encoding', description: '十进制 HTML 实体编码' },
  { name: 'escapequotes', group: 'encoding', description: '引号转义' },
  { name: 'hex2char', group: 'encoding', description: '十六进制转字符' },
  { name: 'hexentities', group: 'encoding', description: 'HTML 十六进制实体编码' },
  { name: 'htmlencode', group: 'encoding', description: 'HTML 实体编码' },
  { name: 'lowercase', group: 'encoding', description: '关键字转小写' },
  { name: 'ord2ascii', group: 'encoding', description: 'ORD 替换为 ASCII' },
  { name: 'overlongutf8', group: 'encoding', description: '超长 UTF-8 编码' },
  { name: 'overlongutf8more', group: 'encoding', description: '更多超长 UTF-8 变体' },
  { name: 'percentage', group: 'encoding', description: '百分号编码' },
  { name: 'uppercase', group: 'encoding', description: '关键字转大写' },

  // WAF 专用
  { name: 'bluecoat', group: 'waf', description: 'BlueCoat 代理绕过' },
  { name: 'luanginx', group: 'waf', description: 'Lua/Nginx WAF 绕过' },
  { name: 'luanginxmore', group: 'waf', description: 'Lua/Nginx WAF 增强绕过' },
  { name: 'modsecurityversioned', group: 'waf', description: 'ModSecurity 版本注释绕过' },
  { name: 'modsecurityzeroversioned', group: 'waf', description: 'ModSecurity 零版本注释绕过' },
  { name: 'varnish', group: 'waf', description: 'Varnish 缓存/WAF 绕过' },
  { name: 'xforwardedfor', group: 'waf', description: 'X-Forwarded-For 头绕过' },

  // DBMS 专用
  { name: 'space2mssqlblank', group: 'dbms', description: 'MSSQL 空白字符替换' },
  { name: 'space2mssqlhash', group: 'dbms', description: 'MSSQL 空格替换为 # 注释' },
  { name: 'space2mysqlblank', group: 'dbms', description: 'MySQL 空白字符替换' },
  { name: 'space2mysqldash', group: 'dbms', description: 'MySQL 空格替换为 -- 注释' },
  { name: 'sp_password', group: 'dbms', description: 'MSSQL sp_password 注释绕过' },
  { name: 'if2case', group: 'dbms', description: 'IF 替换为 CASE' },
  { name: 'ifnull2casewhenisnull', group: 'dbms', description: 'IFNULL 替换为 CASE WHEN ISNULL' },
  { name: 'ifnull2ifisnull', group: 'dbms', description: 'IFNULL 替换为 IF(ISNULL())' },
  { name: 'informationschemacomment', group: 'dbms', description: 'information_schema 加注释' },
  { name: 'schemasplit', group: 'dbms', description: 'schema/表名拆分绕过' },
  { name: 'scientific', group: 'dbms', description: '数字使用科学计数法' },
  { name: 'sleep2getlock', group: 'dbms', description: 'SLEEP 替换为 GET_LOCK' },
  { name: 'dunion', group: 'dbms', description: 'Oracle 双 UNION 混淆' },
  { name: '0eunion', group: 'dbms', description: '0e 联合查询混淆' },
];

export const SQLMAP_TAMPER_PRESETS: SQLMapTamperPreset[] = [
  {
    id: 'wafbypass',
    label: '弱WAF 关键词删除',
    description: '平台内置 wafbypass：重叠双写还原被删关键词，/**/ 代替空格（实测可用）',
    tampers: ['wafbypass'],
  },
  {
    id: 'waf',
    label: '通用 WAF',
    description: '空格注释 + BETWEEN + 随机大小写 + ModSecurity 版本注释',
    tampers: ['space2comment', 'between', 'randomcase', 'modsecurityversioned'],
  },
  {
    id: 'mysql',
    label: 'MySQL',
    description: '空格注释 + 逐字符编码 + 随机大小写 + BETWEEN',
    tampers: ['space2comment', 'charencode', 'randomcase', 'between'],
  },
  {
    id: 'mssql',
    label: 'MSSQL',
    description: 'MSSQL 空白 + 随机大小写 + 编码 + sp_password',
    tampers: ['space2mssqlblank', 'randomcase', 'charencode', 'sp_password'],
  },
  {
    id: 'postgres',
    label: 'PostgreSQL / Oracle',
    description: 'BETWEEN + 随机大小写 + 逐字符编码',
    tampers: ['between', 'randomcase', 'charencode'],
  },
  {
    id: 'modsec',
    label: 'ModSecurity',
    description: '版本注释 + 空格注释 + 随机大小写 + BETWEEN',
    tampers: ['modsecurityversioned', 'space2comment', 'randomcase', 'between'],
  },
  {
    id: 'space',
    label: '绕过空格',
    description: '注释、加号与随机空白替换空格',
    tampers: ['space2comment', 'space2plus', 'space2randomblank'],
  },
  {
    id: 'encoding',
    label: '编码绕过',
    description: '逐字符/双重/Unicode/百分号/Base64 编码组合',
    tampers: ['charencode', 'chardoubleencode', 'charunicodeencode', 'percentage', 'base64encode'],
  },
  {
    id: 'comment',
    label: '注释 / 大小写',
    description: '随机大小写、随机注释与版本注释关键字',
    tampers: ['randomcase', 'randomcomments', 'versionedkeywords', 'versionedmorekeywords'],
  },
];

export function isKnownTamper(name: string): boolean {
  return SQLMAP_TAMPERS.some((tamper) => tamper.name === name);
}
