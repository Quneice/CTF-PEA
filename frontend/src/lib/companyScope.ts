// lib/companyScope.ts — 企业资产范围文本 ↔ 规则(Phase 2 基建)。
// 语义移植 up:web/src/lib/company-scope.ts(6997a46)的行分类判定:
// cidr(ip/前缀) → ip → domain(含 URL,主机名为 IP 时归一化为 ip 规则)→ icp → keyword。
// 与上游的差异(桌面版简化,plan Task 1 约定):只返回规则列表,不返回逐行报错、
// 不做域名字符集等合法性校验(校验由后端写入时把守);scopeRulesToText 以"修剪空白后
// roundtrip 恒等"为目标,供编辑框回填。

import type { CompanyScopeKind } from "./types";

/** 一条企业资产范围规则(上游 CompanyScopeRule 的桌面命名)。 */
export interface ScopeRule {
  kind: CompanyScopeKind;
  value: string;
}

function isIPv4(value: string): boolean {
  const parts = value.split(".");
  return (
    parts.length === 4 && parts.every((part) => (part === "0" || /^[1-9]\d{0,2}$/.test(part)) && Number(part) <= 255)
  );
}

function isIPv6(value: string): boolean {
  if (!value.includes(":") || /[^0-9a-f:.]/i.test(value) || value.includes(":::")) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const countSegments = (half: string): number | null => {
    if (!half) return 0;
    let count = 0;
    const segments = half.split(":");
    for (const [index, segment] of segments.entries()) {
      if (segment.includes(".")) {
        if (index !== segments.length - 1 || !isIPv4(segment)) return null;
        count += 2;
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(segment)) return null;
        count++;
      }
    }
    return count;
  };
  const left = countSegments(halves[0]);
  const right = countSegments(halves[1] ?? "");
  if (left === null || right === null) return false;
  return halves.length === 2 ? left + right < 8 : left === 8;
}

function ipVersion(value: string): 4 | 6 | null {
  if (isIPv4(value)) return 4;
  if (isIPv6(value)) return 6;
  return null;
}

/** 长得像 IP(含非法形态,如 999.1.1.1):用于「x/y」的 cidr 判定与报错归类。 */
function looksLikeIPAddress(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.includes("://") || /\s/.test(trimmed)) return false;
  if ((trimmed.match(/:/g) ?? []).length >= 2) {
    let validSegments = 0;
    for (const part of trimmed.split(":")) {
      if (!part) {
        if (validSegments > 0 || trimmed.startsWith("::")) return true;
        continue;
      }
      if (part.length > 4 || !/^[0-9a-f]+$/i.test(part)) return false;
      validSegments++;
      if (validSegments >= 2) return true;
    }
    return false;
  }
  return trimmed.includes(".") && /^[0-9.]+$/.test(trimmed);
}

/** 从任意输入(URL / 裸域名 / protocol-relative)取 hostname;失败返回 null。 */
function domainHostname(value: string): string | null {
  try {
    let candidate = value;
    if (value.startsWith("//")) candidate = `http:${value}`;
    else if (!value.includes("://")) candidate = `http://${value}`;
    return (
      new URL(candidate)
        .hostname.replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")
        .toLowerCase() || null
    );
  } catch {
    return null;
  }
}

/** 单行分类(上游 classifyCompanyScopeLine 的判定树,去掉合法性校验)。 */
function classifyRule(value: string): ScopeRule {
  const separator = value.lastIndexOf("/");
  if (
    separator > 0 &&
    (ipVersion(value.slice(0, separator)) !== null || looksLikeIPAddress(value.slice(0, separator)))
  ) {
    return { kind: "cidr", value };
  }
  if (ipVersion(value) !== null) return { kind: "ip", value };

  const looksLikeDomain = value.includes("://") || (!/\s/.test(value) && value.includes("."));
  if (looksLikeDomain) {
    // URL 里主机名是 IP → 规则值归一化为主机名(与上游一致);域名规则保留原值
    const hostname = domainHostname(value);
    if (hostname && ipVersion(hostname) !== null) return { kind: "ip", value: hostname };
    return { kind: "domain", value };
  }
  if (/icp|备案/i.test(value)) return { kind: "icp", value };
  return { kind: "keyword", value };
}

/** 逐行解析范围文本为规则;空行跳过,行首尾空白修剪;每行必有归类。 */
export function parseScopeText(text: string): ScopeRule[] {
  const rules: ScopeRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const value = raw.trim();
    if (!value) continue;
    rules.push(classifyRule(value));
  }
  return rules;
}

/** 规则回填为编辑框文本(每行一条,取修剪后的 value;与 parseScopeText 构成 roundtrip)。 */
export function scopeRulesToText(rules: ScopeRule[]): string {
  return rules.map((rule) => rule.value.trim()).join("\n");
}
