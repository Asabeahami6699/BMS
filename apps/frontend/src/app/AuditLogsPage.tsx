import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { AuditLogRecord } from "./api";
import { AdminDataTable, filterRowsBySearch } from "../components/AdminDataTable";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { useBranchesLiveSync } from "./hooks/useBranchesLiveSync";
import { useBranchesStore } from "./stores/branchesStore";
import { useAuditLogsStore } from "./stores/auditLogsStore";
import { formatBranchLabel } from "./branchDisplay";

type AuditRow = AuditLogRecord & {
  branchLabel: string;
  actorDisplay: string;
  ipDisplay: string;
};

function formatIpAddress(ip?: string): string {
  if (!ip || !ip.trim()) return "—";
  const cleaned = ip.trim().replace(/^::ffff:/i, "");
  if (cleaned === "::1" || cleaned === "127.0.0.1" || cleaned === "0:0:0:0:0:0:0:1") {
    return "127.0.0.1 (localhost)";
  }
  return cleaned;
}

function formatActorDisplay(row: AuditLogRecord): string {
  const name = row.actorName?.trim();
  const email = row.actorEmail?.trim();
  if (name && email && name.toLowerCase() !== email.toLowerCase()) {
    return `${name} (${email})`;
  }
  return name || email || row.actorUserId || "—";
}

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function statusMeaning(code: number): string {
  if (code === 200) return "Success";
  if (code === 201) return "Created";
  if (code === 202) return "Accepted";
  if (code === 204) return "No content";
  if (code === 400) return "Bad request";
  if (code === 401) return "Unauthorized";
  if (code === 403) return "Forbidden";
  if (code === 404) return "Not found";
  if (code === 409) return "Conflict";
  if (code === 422) return "Unprocessable";
  if (code === 429) return "Too many requests";
  if (code >= 500) return "Server error";
  if (code >= 400) return "Client error";
  if (code >= 300) return "Redirect";
  if (code >= 200) return "Success";
  return "Unknown";
}

function formatStatus(code: number): string {
  return `${code} (${statusMeaning(code)})`;
}

function statusClass(code: number): string {
  if (code >= 500) {
    return "status-pill status-pill--inactive";
  }
  if (code >= 400) {
    return "status-pill status-pill--warning";
  }
  return "status-pill status-pill--active";
}

function formatEntityLabel(entityType?: string): string {
  if (!entityType) return "";
  return entityType.replace(/_/g, " ");
}

function formatSnapshotValue(value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "—";
  if (typeof value === "string") return value.trim() === "" ? '""' : value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

type DiffRow = {
  field: string;
  before: string;
  after: string;
  changed: boolean;
};

function buildSnapshotDiffRows(row: AuditRow): DiffRow[] {
  const before = row.beforeSnapshot ?? null;
  const after = row.afterSnapshot ?? null;
  if (!before && !after) {
    return [];
  }
  const changedSet = new Set(row.changedFields ?? []);
  const keys = Array.from(
    new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])
  ).sort((a, b) => {
    const ac = changedSet.has(a) ? 0 : 1;
    const bc = changedSet.has(b) ? 0 : 1;
    if (ac !== bc) return ac - bc;
    return a.localeCompare(b);
  });

  return keys.map((field) => {
    const bVal = before ? formatSnapshotValue(before[field]) : "—";
    const aVal = after ? formatSnapshotValue(after[field]) : "—";
    const changed = changedSet.size > 0 ? changedSet.has(field) : bVal !== aVal;
    return { field, before: bVal, after: aVal, changed };
  });
}

type AuditCategory =
  | "all"
  | "security"
  | "withdrawals"
  | "reversals"
  | "till"
  | "profiles_roles"
  | "approvals";

const AUDIT_CATEGORY_CHIPS: Array<{ id: AuditCategory; label: string }> = [
  { id: "all", label: "All events" },
  { id: "security", label: "High-risk security" },
  { id: "withdrawals", label: "Withdrawals" },
  { id: "reversals", label: "Reversals" },
  { id: "till", label: "Till & Cash" },
  { id: "profiles_roles", label: "Profiles & Roles" },
  { id: "approvals", label: "Approvals" }
];

function isHighRiskSecurityRow(row: AuditRow): boolean {
  if (row.metadata && row.metadata.highRisk === true) {
    return true;
  }
  const hay = `${row.action} ${row.path} ${row.entityType ?? ""}`.toLowerCase();
  if (/owner drawing|capital entry|voided capital|commission.*capital|approval.*workflow|changed customer phone|changed staff role|role_permissions|role_assignment|deleted staff/.test(hay)) {
    return true;
  }
  if (
    row.entityType === "customer" &&
    Array.isArray(row.changedFields) &&
    row.changedFields.includes("phone")
  ) {
    return true;
  }
  return false;
}

function matchesAuditCategory(row: AuditRow, cat: AuditCategory): boolean {
  if (cat === "all") return true;
  if (cat === "security") return isHighRiskSecurityRow(row);
  const hay = `${row.action} ${row.path} ${row.entityType ?? ""}`.toLowerCase();
  if (cat === "withdrawals") return /withdraw|payout|momo/.test(hay);
  if (cat === "reversals") return /revers/.test(hay);
  if (cat === "till") return /float|till|closing|variance|overage|shortage|capital/.test(hay);
  if (cat === "profiles_roles") return /profile|role|permission|user|password|commission|customer/.test(hay);
  if (cat === "approvals") return /approv|reject|callover|batch|registration|workflow/.test(hay);
  return true;
}

function escapeCsvCell(value: unknown): string {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function downloadAuditLogsCsv(rows: AuditRow[]): void {
  const header = [
    "Seq #",
    "Timestamp",
    "Action",
    "Entity Type",
    "Entity ID",
    "Changed Fields",
    "Before Snapshot",
    "After Snapshot",
    "Method",
    "Path",
    "Status",
    "Actor Name",
    "Actor Username / Email",
    "Actor Role",
    "Actor ID",
    "Branch",
    "IP Address",
    "Entry SHA-256"
  ];
  const lines = [
    header.join(","),
    ...rows.map((r) =>
      [
        r.seqNo ?? "",
        r.createdAt,
        r.action,
        r.entityType ?? "",
        r.entityId ?? "",
        (r.changedFields ?? []).join("; "),
        r.beforeSnapshot ? JSON.stringify(r.beforeSnapshot) : "",
        r.afterSnapshot ? JSON.stringify(r.afterSnapshot) : "",
        r.method,
        r.path,
        formatStatus(r.statusCode),
        r.actorName ?? "",
        r.actorEmail ?? "",
        r.actorRole ?? "",
        r.actorUserId ?? "",
        r.branchLabel,
        r.ipDisplay,
        r.entryHash ?? ""
      ]
        .map(escapeCsvCell)
        .join(",")
    )
  ];
  const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function AuditLogsPage() {
  const { showToast } = useToast();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<AuditCategory>("all");
  const [selected, setSelected] = useState<AuditRow | null>(null);
  useBranchesLiveSync();
  const branches = useBranchesStore((s) => s.branches);

  const {
    rows,
    loading,
    error,
    lastFetchedAt,
    verification,
    verifying,
    hydrate,
    verifyChain,
    startLiveSync,
    stopLiveSync
  } = useAuditLogsStore(
    useShallow((s) => ({
      rows: s.rows,
      loading: s.loading,
      error: s.error,
      lastFetchedAt: s.lastFetchedAt,
      verification: s.verification,
      verifying: s.verifying,
      hydrate: s.hydrate,
      verifyChain: s.verifyChain,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync
    }))
  );

  useEffect(() => {
    hydrate();
    startLiveSync();
    return () => stopLiveSync();
  }, [hydrate, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  const labeled = useMemo(
    () =>
      rows.map((row) => ({
        ...row,
        branchLabel: row.branchName || formatBranchLabel(row.branchId, branches),
        actorDisplay: formatActorDisplay(row),
        ipDisplay: formatIpAddress(row.ipAddress)
      })),
    [rows, branches]
  );

  const categoryFiltered = useMemo(
    () => labeled.filter((row) => matchesAuditCategory(row, category)),
    [labeled, category]
  );

  const filtered = filterRowsBySearch(categoryFiltered, search, [
    "action",
    "actorDisplay",
    "actorName",
    "actorEmail",
    "actorRole",
    "actorUserId",
    "branchLabel",
    "ipDisplay",
    "method",
    "path",
    "entityType",
    "entityId"
  ]);

  const selectedDiffRows = useMemo(
    () => (selected ? buildSnapshotDiffRows(selected) : []),
    [selected]
  );

  const showLoading = loading && lastFetchedAt == null;

  async function handleVerifyIntegrity() {
    const res = await verifyChain();
    if (!res) return;
    if (res.migrationPending) {
      showToast("Apply migration 106 in Supabase to enable cryptographic chain sealing", "info");
    } else if (res.valid) {
      showToast(
        `Audit chain intact — ${res.checkedCount} sealed record(s) verified`,
        "success"
      );
    } else {
      showToast(
        `Integrity failure at sequence #${res.brokenSeqNo ?? "?"}: ${res.reason ?? "Tampering detected"}`,
        "error"
      );
    }
  }

  return (
    <div className="audit-logs-page">
      <header className="audit-logs-page__header">
        <div>
          <h2>Audit logs</h2>
          <p className="muted">
            Append-only, SHA-256 hash-chained audit trail with before/after financial field
            snapshots. Click any row to inspect field diffs and cryptographic seal metadata.
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="button"
            disabled={verifying}
            onClick={() => void handleVerifyIntegrity()}
          >
            {verifying ? "Verifying chain…" : "Verify chain integrity"}
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={filtered.length === 0}
            onClick={() => {
              downloadAuditLogsCsv(filtered);
              showToast(`Exported ${filtered.length} audit log row(s) to CSV`, "success");
            }}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={loading}
            onClick={() => {
              void Promise.allSettled([
                useAuditLogsStore.getState().refresh(),
                useBranchesStore.getState().refreshSilent()
              ]);
            }}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      {verification ? (
        <section
          className={`card audit-integrity-banner ${
            verification.migrationPending
              ? "audit-integrity-banner--warn"
              : verification.valid
                ? "audit-integrity-banner--ok"
                : "audit-integrity-banner--bad"
          }`}
          role="status"
        >
          <div className="audit-integrity-banner__main">
            <strong>
              {verification.migrationPending
                ? "Hash-chain migration pending"
                : verification.valid
                  ? `Cryptographic chain intact · ${verification.checkedCount} sealed record(s) verified`
                  : `Integrity alert · Chain broken at sequence #${verification.brokenSeqNo ?? "?"}`}
            </strong>
            <p className="muted">
              {verification.reason
                ? verification.reason
                : verification.checkedCount > 0
                  ? `Sequence #1 → #${verification.latestSeqNo} verified with zero gaps or tampering${
                      verification.legacyUnchainedCount > 0
                        ? ` (${verification.legacyUnchainedCount} legacy pre-migration row(s) excluded)`
                        : ""
                    }. Latest digest: ${verification.latestHash?.slice(0, 16) ?? "—"}…`
                  : `No sealed entries yet${
                      verification.legacyUnchainedCount > 0
                        ? ` (${verification.legacyUnchainedCount} legacy pre-migration row(s))`
                        : ""
                    }. New mutations will be sealed automatically.`}
            </p>
          </div>
          <span className="muted audit-integrity-banner__time">
            Verified {formatWhen(verification.verifiedAt)}
          </span>
        </section>
      ) : null}

      <div className="audit-filter-chips" role="group" aria-label="Quick audit category filters">
        {AUDIT_CATEGORY_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={`statements-filter-pill${
              category === chip.id ? " statements-filter-pill--active" : ""
            }`}
            onClick={() => setCategory(chip.id)}
          >
            {chip.label}
          </button>
        ))}
      </div>

      <section className="card agents-page__table-card">
        <AdminDataTable
          columns={[
            {
              key: "when",
              label: "When",
              render: (row) => (
                <div>
                  <span>{formatWhen(row.createdAt)}</span>
                  {row.seqNo != null ? (
                    <small className="muted audit-log-seq" style={{ display: "block" }}>
                      Seq #{row.seqNo}
                    </small>
                  ) : null}
                </div>
              )
            },
            {
              key: "actor",
              label: "Actor",
              render: (row) => (
                <div>
                  <strong>{row.actorName || row.actorEmail || row.actorUserId || "—"}</strong>
                  <small className="muted" style={{ display: "block" }}>
                    {[row.actorEmail && row.actorEmail !== row.actorName ? row.actorEmail : null, row.actorRole]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </small>
                </div>
              )
            },
            {
              key: "activity",
              label: "Activity",
              render: (row) => (
                <div className="audit-activity-cell">
                  <strong>{row.action}</strong>
                  {row.entityType || (row.changedFields && row.changedFields.length > 0) ? (
                    <div className="audit-activity-cell__badges">
                      {isHighRiskSecurityRow(row) ? (
                        <span className="audit-meta-pill audit-meta-pill--security">
                          High-risk
                        </span>
                      ) : null}
                      {row.entityType ? (
                        <span className="audit-meta-pill">
                          {formatEntityLabel(row.entityType)}
                        </span>
                      ) : null}
                      {row.changedFields && row.changedFields.length > 0 ? (
                        <span className="audit-meta-pill audit-meta-pill--diff">
                          {row.changedFields.length} field{row.changedFields.length === 1 ? "" : "s"} changed
                        </span>
                      ) : row.beforeSnapshot || row.afterSnapshot ? (
                        <span className="audit-meta-pill audit-meta-pill--diff">Snapshot</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            },
            {
              key: "status",
              label: "Status",
              render: (row) => (
                <span className={statusClass(row.statusCode)}>{formatStatus(row.statusCode)}</span>
              )
            },
            {
              key: "branch",
              label: "Branch",
              render: (row) => row.branchLabel
            }
          ]}
          rows={filtered}
          rowKey={(row) => row.id}
          search={search}
          onSearchChange={setSearch}
          searchPlaceholder="Search activity, entity, actor, branch…"
          emptyMessage={showLoading ? "Loading audit logs…" : "No audit entries yet."}
          onRowClick={(row) => setSelected(row)}
        />
      </section>

      <Modal
        open={selected !== null}
        title="Audit log details"
        subtitle={
          selected
            ? `${formatWhen(selected.createdAt)}${selected.seqNo != null ? ` · Seq #${selected.seqNo}` : ""}`
            : undefined
        }
        onClose={() => setSelected(null)}
        panelClassName="modal-panel--audit-detail"
        footer={
          <button type="button" className="button secondary" onClick={() => setSelected(null)}>
            Close
          </button>
        }
      >
        {selected ? (
          <div className="audit-detail-stack">
            <dl className="audit-log-detail">
              <div>
                <dt>Activity</dt>
                <dd>{selected.action}</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <span className={statusClass(selected.statusCode)}>
                    {formatStatus(selected.statusCode)}
                  </span>
                </dd>
              </div>
              {selected.entityType ? (
                <div>
                  <dt>Entity</dt>
                  <dd className="audit-log-detail__mono">
                    {formatEntityLabel(selected.entityType)}
                    {selected.entityId ? ` · ${selected.entityId}` : ""}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Actor role</dt>
                <dd>{selected.actorRole ?? "—"}</dd>
              </div>
              <div>
                <dt>Actor user</dt>
                <dd>
                  <strong>{selected.actorName || selected.actorEmail || selected.actorUserId || "—"}</strong>
                  {selected.actorEmail && selected.actorEmail !== selected.actorName ? (
                    <div className="muted">{selected.actorEmail}</div>
                  ) : null}
                  {selected.actorUserId ? (
                    <div className="audit-log-detail__mono muted" style={{ fontSize: "0.78rem" }}>
                      ID: {selected.actorUserId}
                    </div>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt>Branch</dt>
                <dd>{selected.branchLabel}</dd>
              </div>
              <div>
                <dt>Method &amp; path</dt>
                <dd className="audit-log-detail__mono audit-logs-page__path">
                  {selected.method || "—"} {selected.path || "—"}
                </dd>
              </div>
              <div>
                <dt>IP address</dt>
                <dd className="audit-log-detail__mono">{selected.ipDisplay}</dd>
              </div>
              <div>
                <dt>Log ID</dt>
                <dd className="audit-log-detail__mono">{selected.id}</dd>
              </div>
            </dl>

            {selectedDiffRows.length > 0 ? (
              <section className="audit-diff-section">
                <h4>Before vs. after field snapshot</h4>
                <div className="audit-diff-table-wrap">
                  <table className="audit-diff-table">
                    <thead>
                      <tr>
                        <th>Field</th>
                        <th>Before</th>
                        <th>After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedDiffRows.map((diff) => (
                        <tr
                          key={diff.field}
                          className={diff.changed ? "audit-diff-row--changed" : undefined}
                        >
                          <td className="audit-log-detail__mono">{diff.field}</td>
                          <td className="audit-diff-val audit-diff-val--before">{diff.before}</td>
                          <td className="audit-diff-val audit-diff-val--after">{diff.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}

            {selected.metadata && Object.keys(selected.metadata).length > 0 ? (
              <section className="audit-diff-section">
                <h4>Context metadata</h4>
                <dl className="audit-log-detail audit-log-detail--compact">
                  {Object.entries(selected.metadata).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd className="audit-log-detail__mono">{formatSnapshotValue(v)}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null}

            {selected.entryHash ? (
              <section className="audit-seal-box">
                <h4>Cryptographic integrity seal (append-only)</h4>
                <dl className="audit-log-detail audit-log-detail--compact">
                  <div>
                    <dt>Sequence #</dt>
                    <dd className="audit-log-detail__mono">#{selected.seqNo ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Previous hash</dt>
                    <dd className="audit-log-detail__mono">{selected.prevHash ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>Entry SHA-256</dt>
                    <dd className="audit-log-detail__mono">{selected.entryHash}</dd>
                  </div>
                </dl>
              </section>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
