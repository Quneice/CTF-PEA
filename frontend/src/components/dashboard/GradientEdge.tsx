/** 渐变顶边:负边距贴卡片顶边的渐变条(className 传完整 from/to 类名,Tailwind JIT 不支持插值)。 */
export default function GradientEdge({ className }: { className: string }) {
  return <div data-testid="gradient-edge" aria-hidden className={`-mx-4 -mt-4 mb-3 h-1 rounded-t-xl bg-gradient-to-r ${className}`} />;
}
