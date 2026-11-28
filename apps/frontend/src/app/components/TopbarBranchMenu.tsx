import { useEffect, useMemo, useRef, useState } from "react";
import type { Branch } from "../api";
import { formatBranchLabel } from "../branchDisplay";

type Props = {
  branches: Branch[];
  selectedBranch: string;
  allBranchesScope: string;
  onSelectBranch: (nextBranchId: string) => void;
};

export function TopbarBranchMenu({
  branches,
  selectedBranch,
  allBranchesScope,
  onSelectBranch
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const activeValue = selectedBranch || allBranchesScope;

  const activeLabel = useMemo(() => {
    if (activeValue === allBranchesScope) {
      return "All branches";
    }
    const found = branches.find((b) => b.id === activeValue);
    if (found) {
      return `${found.name} (${found.code})`;
    }
    return formatBranchLabel(activeValue, branches);
  }, [activeValue, allBranchesScope, branches]);

  const missingBranchOption =
    activeValue !== allBranchesScope && !branches.some((b) => b.id === activeValue)
      ? { id: activeValue, label: formatBranchLabel(activeValue, branches) }
      : null;

  function cancelClose() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, 160);
  }

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
      cancelClose();
    };
  }, []);

  function handleSelect(next: string) {
    onSelectBranch(next);
    setOpen(false);
  }

  return (
    <div
      className={`dash-header-branch${open ? " is-open" : ""}`}
      ref={rootRef}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") {
          cancelClose();
          setOpen(true);
        }
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") {
          scheduleClose();
        }
      }}
    >
      <span className="dash-header-branch__label" id="active-branch-context-label">
        Branch context
      </span>

      <button
        id="active-branch-context"
        type="button"
        className="dash-header-branch__select dash-header-branch__select-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby="active-branch-context-label active-branch-context"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="dash-header-branch__value">{activeLabel}</span>
        <svg
          className="dash-header-branch__chevron"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {open ? (
        <div
          className="dash-header-branch__panel dash-panel-enter"
          role="listbox"
          aria-label="Select branch context"
        >
          <div className="dash-header-branch__panel-head">
            <span>Switch branch</span>
            <span className="dash-header-branch__count">{branches.length}</span>
          </div>

          <button
            type="button"
            role="option"
            aria-selected={activeValue === allBranchesScope}
            className={`dash-header-branch__item${activeValue === allBranchesScope ? " is-selected" : ""}`}
            onClick={() => handleSelect(allBranchesScope)}
          >
            <span className="dash-header-branch__item-text">
              <span className="dash-header-branch__dot dash-header-branch__dot--all" aria-hidden />
              <span>All branches</span>
            </span>
            {activeValue === allBranchesScope ? (
              <span className="dash-header-branch__check" aria-hidden>
                ✓
              </span>
            ) : null}
          </button>

          {missingBranchOption ? (
            <button
              type="button"
              role="option"
              aria-selected={activeValue === missingBranchOption.id}
              className="dash-header-branch__item is-selected"
              onClick={() => handleSelect(missingBranchOption.id)}
            >
              <span className="dash-header-branch__item-text">
                <span className="dash-header-branch__dot" aria-hidden />
                <span>{missingBranchOption.label}</span>
              </span>
              <span className="dash-header-branch__check" aria-hidden>
                ✓
              </span>
            </button>
          ) : null}

          {branches.length > 0 ? <div className="dash-profile-panel__divider" role="separator" /> : null}

          <div className="dash-header-branch__list">
            {branches.map((b) => {
              const selected = activeValue === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`dash-header-branch__item${selected ? " is-selected" : ""}`}
                  onClick={() => handleSelect(b.id)}
                >
                  <span className="dash-header-branch__item-text">
                    <span className="dash-header-branch__dot" aria-hidden />
                    <span className="dash-header-branch__name">{b.name}</span>
                    <span className="dash-header-branch__code">{b.code}</span>
                  </span>
                  {selected ? (
                    <span className="dash-header-branch__check" aria-hidden>
                      ✓
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
