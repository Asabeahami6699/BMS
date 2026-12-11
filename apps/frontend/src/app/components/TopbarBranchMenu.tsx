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

  const activeValue = selectedBranch || allBranchesScope;

  const activeBranch = useMemo(
    () => branches.find((b) => b.id === activeValue) ?? null,
    [activeValue, branches]
  );

  const activeLabel = useMemo(() => {
    if (activeValue === allBranchesScope) {
      return "All branches";
    }
    if (activeBranch) {
      return `${activeBranch.name} (${activeBranch.code})`;
    }
    return formatBranchLabel(activeValue, branches);
  }, [activeValue, activeBranch, allBranchesScope, branches]);

  const missingBranchOption =
    activeValue !== allBranchesScope && !branches.some((b) => b.id === activeValue)
      ? { id: activeValue, label: formatBranchLabel(activeValue, branches) }
      : null;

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
    };
  }, []);

  function handleSelect(next: string) {
    onSelectBranch(next);
    setOpen(false);
  }

  const filtered = activeValue !== allBranchesScope;

  return (
    <div className={`dash-header-branch${open ? " is-open" : ""}`} ref={rootRef}>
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
      <button
        type="button"
        className={`dash-icon-btn dash-header-branch__trigger${filtered ? " has-filter" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Branch context: ${activeLabel}`}
        title={activeLabel}
        onClick={() => setOpen((v) => !v)}
      >
        <svg
          className="dash-header-branch__glyph"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 20V9.5L12 4l8 5.5V20"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinejoin="round"
          />
          <path
            d="M9 20v-6h6v6M8 11h.01M12 11h.01M16 11h.01M8 14.5h.01M16 14.5h.01"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
          />
        </svg>
        {filtered ? <span className="dash-header-branch__badge" aria-hidden /> : null}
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
