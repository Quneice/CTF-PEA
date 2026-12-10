// escStack.ts — 弹层 Esc 关闭的全局层栈(终审 I-3)。
// 问题:Modal / Drawer 各自挂 window keydown,堆叠时一次 Esc 会把所有层一起关掉。
// 方案:每实例 open 时入栈(拿到 release 句柄),close / 卸载时出栈;window 上只挂
// 一个共享 keydown 监听,且只响应当前栈顶(最后入栈的层)→ 一次 Esc 只关一层。

export type EscLayerRelease = () => void;

interface EscLayer {
  onClose: () => void;
}

const stack: EscLayer[] = [];
let attached = false;

function onKey(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  const top = stack[stack.length - 1];
  if (!top) return;
  top.onClose();
}

function attach() {
  if (attached) return;
  attached = true;
  window.addEventListener("keydown", onKey);
}

function detachIfIdle() {
  if (stack.length > 0 || !attached) return;
  attached = false;
  window.removeEventListener("keydown", onKey);
}

/** open 时登记一层;返回 release:close / 卸载时调用(出栈;重复调用幂等)。 */
export function pushEscLayer(onClose: () => void): EscLayerRelease {
  const layer: EscLayer = { onClose };
  stack.push(layer);
  attach();
  return () => {
    const i = stack.indexOf(layer);
    if (i >= 0) stack.splice(i, 1);
    detachIfIdle();
  };
}
