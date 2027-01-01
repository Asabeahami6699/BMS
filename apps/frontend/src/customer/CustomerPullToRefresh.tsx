import { useEffect, useRef, useState, type ReactNode } from "react";

const PULL_THRESHOLD = 64;
const PULL_MAX = 92;

type Props = {
  refreshing: boolean;
  disabled?: boolean;
  onRefresh: () => Promise<void> | void;
  children: ReactNode;
};

function pageAtTop(): boolean {
  return window.scrollY <= 0 && document.documentElement.scrollTop <= 0;
}

export function CustomerPullToRefresh({ refreshing, disabled = false, onRefresh, children }: Props) {
  const startY = useRef<number | null>(null);
  const pullRef = useRef(0);
  const pulling = useRef(false);
  const [pull, setPull] = useState(0);

  useEffect(() => {
    if (refreshing) {
      pullRef.current = PULL_THRESHOLD;
      setPull(PULL_THRESHOLD);
      return;
    }
    if (!pulling.current) {
      pullRef.current = 0;
      setPull(0);
    }
  }, [refreshing]);

  function setPullDistance(next: number) {
    pullRef.current = next;
    setPull(next);
  }

  function resetPull() {
    startY.current = null;
    pulling.current = false;
    if (!refreshing) {
      setPullDistance(0);
    }
  }

  async function finishPull() {
    const shouldRefresh = pullRef.current >= PULL_THRESHOLD && !refreshing && !disabled;
    startY.current = null;
    pulling.current = false;
    if (!shouldRefresh) {
      setPullDistance(0);
      return;
    }
    setPullDistance(PULL_THRESHOLD);
    try {
      await onRefresh();
    } finally {
      setPullDistance(0);
    }
  }

  useEffect(() => {
    const node = document.querySelector<HTMLElement>(".cust-main");
    if (!node) {
      return;
    }

    function onPointerDown(event: PointerEvent) {
      if (disabled || refreshing || event.button !== 0 || !pageAtTop()) {
        return;
      }
      startY.current = event.clientY;
      pulling.current = false;
    }

    function onPointerMove(event: PointerEvent) {
      if (startY.current == null || disabled || refreshing) {
        return;
      }
      const delta = event.clientY - startY.current;
      if (delta <= 8) {
        if (pulling.current) {
          setPullDistance(0);
        }
        return;
      }
      if (!pageAtTop() && !pulling.current) {
        resetPull();
        return;
      }
      pulling.current = true;
      event.preventDefault();
      setPullDistance(Math.min(PULL_MAX, delta * 0.46));
    }

    function onPointerUp() {
      if (startY.current == null) {
        return;
      }
      void finishPull();
    }

    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointermove", onPointerMove, { passive: false });
    node.addEventListener("pointerup", onPointerUp);
    node.addEventListener("pointercancel", resetPull);
    return () => {
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerup", onPointerUp);
      node.removeEventListener("pointercancel", resetPull);
    };
  }, [disabled, onRefresh, refreshing]);

  const visible = refreshing || pull > 6;
  const ready = pull >= PULL_THRESHOLD;
  const label = refreshing ? "Refreshing…" : ready ? "Release to refresh" : "Pull to refresh";

  return (
    <>
      <div
        className={`cust-ptr${visible ? " is-visible" : ""}${refreshing ? " is-refreshing" : ""}`}
        style={{ height: visible ? Math.max(pull, refreshing ? PULL_THRESHOLD : 0) : 0 }}
        role="status"
        aria-live="polite"
        aria-hidden={!visible}
      >
        <span className="cust-ptr__spin" aria-hidden>
          ↻
        </span>
        <span>{label}</span>
      </div>
      {children}
    </>
  );
}
