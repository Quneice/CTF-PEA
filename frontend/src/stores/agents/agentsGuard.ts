// stores/agents/agentsGuard.ts — 编辑器域过期响应守卫(编辑器 epoch)。
// openEditor/refetchDetail 递增;closeEditor 作废;previewPrompt/loadTriggers/侧列表
// 落地前比对序号,慢的旧 agent 响应一律丢弃(避免 A 的渲染结果/触发器列表串到 B)。
export interface DetailGuard {
  /** 进入新一轮编辑器上下文(打开编辑器/重拉详情),返回本次请求序号 */
  next: () => number;
  /** 当前序号(发起请求时捕获) */
  current: () => number;
  /** 作废在途响应(关闭编辑器/reset) */
  invalidate: () => void;
}

export function createDetailGuard(): DetailGuard {
  let seq = 0;
  return {
    next: () => ++seq,
    current: () => seq,
    invalidate: () => {
      seq++;
    },
  };
}
