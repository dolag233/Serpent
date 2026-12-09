import { useEffect, useRef } from "react";
import { useEscapeLayer } from "./escape-layer-stack";

/**
 * 让原生 <details> 披露控件具备现代浮层行为：指针在面板外按下或按 Escape
 * 时自动关闭。summary 与面板内部点击保持原生切换语义不变，因此既有
 * 「点击 summary 开/关」流程（含 E2E 逐步切换）完全不受影响。
 */
export function useDismissibleDetails<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);

  useEscapeLayer(true, "popover", () => {
    const element = ref.current;
    if (!element || !element.hasAttribute("open")) return false;
    element.removeAttribute("open");
    return true;
  });

  useEffect(() => {
    // 关键：handler 内实时读 ref.current，而不是在 effect 里缓存节点。
    // 工具栏存在条件渲染的兄弟节点（保存/AI 搜索入口等），其显隐会改变
    // details 在子数组中的位置，导致 React 重建该 DOM 节点；若闭包持有
    // 旧节点，hasAttribute("open") 永远为 false，外点关闭会静默失效。
    const getElement = () => ref.current;

    const onMouseDown = (event: MouseEvent) => {
      const element = getElement();
      if (!element || !element.hasAttribute("open")) return;
      if (event.target instanceof Node && element.contains(event.target)) {
        return;
      }
      element.removeAttribute("open");
    };

    document.addEventListener("mousedown", onMouseDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
    };
  }, []);

  return ref;
}
