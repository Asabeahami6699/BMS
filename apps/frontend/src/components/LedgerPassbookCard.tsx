import { useEffect, useMemo, useState } from "react";
import {
  buildLedgerPassbookPages,
  formatAccountAmount,
  ledgerPassbookLinesForAccount,
  type LedgerPassbookEntry,
  type LedgerPassbookPage,
  type LedgerPassbookRow
} from "@bms/shared";
import { printLedgerPassbookPage } from "../app/ledgerPassbookDocument";
import {
  selectLedgerForCustomer,
  useCustomerLedgerStore
} from "../app/stores/customerLedgerStore";
import { useSettingsWorkspaceStore } from "../app/stores/settingsWorkspaceStore";
import { useToast } from "./Toast";

type AccountKind = "savings" | "meba_daakye";

type Props = {
  customerId: string;
  accountType: AccountKind;
  customerName?: string;
  accountNumber?: string;
  controllerName?: string;
  compact?: boolean;
};

function passbookTitle(accountType: AccountKind): string {
  return accountType === "meba_daakye" ? "Meba Daakye passbook" : "Savings passbook";
}

function formatPassbookDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "2-digit"
  });
}

function posterName(entry: LedgerPassbookEntry): string {
  return entry.performedByName?.trim() || entry.recordedByName?.trim() || "";
}

function posterInitials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "—";
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function rowKey(row: LedgerPassbookRow, index: number): string {
  if (row.kind === "entry") {
    return row.entry.id;
  }
  if (row.kind === "brought_forward") {
    return `bf-${index}`;
  }
  return `blank-${index}`;
}

export function LedgerPassbookCard({
  customerId,
  accountType,
  customerName,
  accountNumber,
  controllerName,
  compact = false
}: Props) {
  const { showToast } = useToast();
  const ledger = useCustomerLedgerStore((state) => selectLedgerForCustomer(state, customerId));
  const loading = useCustomerLedgerStore((state) => Boolean(state.loadingByCustomer[customerId]));
  const error = useCustomerLedgerStore((state) => state.errorByCustomer[customerId] ?? null);
  const ensureLedger = useCustomerLedgerStore((state) => state.ensureLedger);
  const startLiveSync = useCustomerLedgerStore((state) => state.startLiveSync);
  const stopLiveSync = useCustomerLedgerStore((state) => state.stopLiveSync);
  const lines = useSettingsWorkspaceStore((state) =>
    ledgerPassbookLinesForAccount(accountType, state.formSetup.ledgerPassbook)
  );
  const hydrateFormSetup = useSettingsWorkspaceStore((state) => state.hydrateSection);

  const [pageNumber, setPageNumber] = useState(1);
  const [refreshing, setRefreshing] = useState(false);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    setPageNumber(1);
    if (!customerId) {
      return;
    }
    void ensureLedger(customerId);
    startLiveSync();
    hydrateFormSetup("formSetup");
    return () => {
      stopLiveSync();
    };
  }, [customerId, ensureLedger, startLiveSync, stopLiveSync, hydrateFormSetup]);

  const pages = useMemo(
    () => buildLedgerPassbookPages(ledger, lines),
    [ledger, lines]
  );
  const activePage: LedgerPassbookPage | null =
    pages[Math.min(Math.max(pageNumber, 1), pages.length) - 1] ?? null;
  const filledCount = ledger.length;
  const title = passbookTitle(accountType);

  async function handleRefresh() {
    if (!customerId || refreshing) {
      return;
    }
    setRefreshing(true);
    try {
      await ensureLedger(customerId, { force: true });
    } finally {
      setRefreshing(false);
    }
  }

  async function handlePrint() {
    if (!activePage || printing) {
      return;
    }
    setPrinting(true);
    try {
      await printLedgerPassbookPage({
        title,
        customerName: customerName || "Customer",
        accountNumber,
        controllerName,
        page: activePage,
        pageCount: pages.length,
        linesPerPage: lines
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not print passbook", "error");
    } finally {
      setPrinting(false);
    }
  }

  return (
    <section
      className={`susu-passbook ledger-passbook${compact ? " is-compact" : ""}`}
      aria-label={title}
    >
      <div className="susu-passbook-head">
        <div className="susu-passbook-title-group">
          <div className="susu-passbook-title-row">
            <h4 className="susu-passbook-title">{title}</h4>
          </div>
          <p className="susu-passbook-sub">
            {lines} lines per page
            {filledCount === 0
              ? " · no entries yet"
              : ` · ${filledCount} entr${filledCount === 1 ? "y" : "ies"}`}
            {pages.length > 1 && activePage ? ` · page ${activePage.pageNumber} of ${pages.length}` : ""}
            {accountType === "meba_daakye" && controllerName
              ? ` · controller ${controllerName}`
              : ""}
          </p>
        </div>
        <div className="susu-passbook-actions">
          <button
            type="button"
            className="button secondary susu-passbook-refresh"
            onClick={() => void handlePrint()}
            disabled={!activePage || printing}
          >
            {printing ? "..." : "Print page"}
          </button>
          <button
            type="button"
            className="button secondary susu-passbook-refresh"
            onClick={() => void handleRefresh()}
            disabled={refreshing || loading}
          >
            {refreshing || loading ? "..." : "Refresh"}
          </button>
        </div>
      </div>

      {pages.length > 1 ? (
        <div className="susu-passbook-switcher" role="tablist" aria-label="Passbook pages">
          {pages.map((page) => (
            <button
              key={page.pageNumber}
              type="button"
              role="tab"
              aria-selected={activePage?.pageNumber === page.pageNumber}
              className={`susu-passbook-tab${activePage?.pageNumber === page.pageNumber ? " is-active" : ""}`}
              onClick={() => setPageNumber(page.pageNumber)}
            >
              Page {page.pageNumber}
            </button>
          ))}
        </div>
      ) : null}

      {error && ledger.length === 0 ? (
        <p className="muted" role="status">
          {error}
        </p>
      ) : loading && ledger.length === 0 ? (
        <p className="muted">Loading passbook…</p>
      ) : activePage ? (
        <div className="ledger-passbook-scroll">
          <table className="ledger-passbook-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Deposit</th>
                <th scope="col">Withdrawal</th>
                <th scope="col">Balance</th>
                <th scope="col">Posted by</th>
              </tr>
            </thead>
            <tbody>
              {activePage.rows.map((row, index) => {
                if (row.kind === "blank") {
                  return (
                    <tr key={rowKey(row, index)} className="ledger-passbook-row is-blank">
                      <td />
                      <td />
                      <td />
                      <td />
                      <td />
                    </tr>
                  );
                }
                if (row.kind === "brought_forward") {
                  return (
                    <tr key={rowKey(row, index)} className="ledger-passbook-row is-brought-forward">
                      <td>B/F</td>
                      <td />
                      <td />
                      <td>{formatAccountAmount(row.balance)}</td>
                      <td />
                    </tr>
                  );
                }
                const name = posterName(row.entry);
                const reversed = row.entry.reversalStatus === "reversed";
                return (
                  <tr
                    key={rowKey(row, index)}
                    className={`ledger-passbook-row${reversed ? " is-reversed" : ""}`}
                    title={reversed ? "Reversed" : undefined}
                  >
                    <td>
                      {formatPassbookDate(row.entry.createdAt)}
                      {reversed ? <span className="ledger-passbook-reversed">Reversed</span> : null}
                    </td>
                    <td className={row.side === "deposit" ? "ledger-passbook-amt ledger-passbook-amt--deposit" : ""}>
                      {row.side === "deposit" ? formatAccountAmount(row.entry.amount) : ""}
                    </td>
                    <td
                      className={
                        row.side === "withdrawal" ? "ledger-passbook-amt ledger-passbook-amt--withdrawal" : ""
                      }
                    >
                      {row.side === "withdrawal" ? formatAccountAmount(row.entry.amount) : ""}
                    </td>
                    <td>{formatAccountAmount(row.entry.balanceAfter)}</td>
                    <td className="ledger-passbook-poster" title={name || undefined}>
                      {posterInitials(name)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
