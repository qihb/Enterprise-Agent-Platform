"use client";

import { useEffect, useState } from "react";

export type ToastTone = "info" | "success" | "error";

type ToastItem = { id: number; message: string; tone: ToastTone };

const DURATION = 4200;
const items: ToastItem[] = [];
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const listener of listeners) listener();
}

export function dismissToast(id: number) {
  const index = items.findIndex((entry) => entry.id === id);
  if (index >= 0) {
    items.splice(index, 1);
    emit();
  }
}

// 模块级轻量提示：任意位置调用即可入队，自动消失，可堆叠。
export function toast(message: string, tone: ToastTone = "info") {
  if (!message) return;
  const item: ToastItem = { id: ++seq, message, tone };
  items.push(item);
  emit();
  setTimeout(() => dismissToast(item.id), DURATION);
}

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>(() => items.slice());

  useEffect(() => {
    const update = () => setList(items.slice());
    listeners.add(update);
    update();
    return () => { listeners.delete(update); };
  }, []);

  if (!list.length) return null;
  return (
    <div className="toast-stack" role="region" aria-label="操作反馈">
      {list.map((item) => (
        <div key={item.id} className={`toast toast--${item.tone}`} role="status" aria-live="polite">
          <span className="toast-message">{item.message}</span>
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => dismissToast(item.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
