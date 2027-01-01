import { formatAccountAmount, formatSusuPaymentBoxHint } from "@bms/shared";
import { useEffect, useMemo, useState } from "react";

import type { Customer } from "../../app/api";
import { getCompanyProfile } from "../../app/api";
import { useAuth } from "../../auth/AuthContext";
import { RowActionsMenu } from "../../components/RowActionsMenu";
import { useToast } from "../../components/Toast";
import { downloadDailyTallySheet, printDailyTallySheet } from "../../app/dailyTallySheetPrint";
import { toUserFacingError } from "../../lib/networkError";
import { buildCollectionReceiptText, shareCustomerText } from "../../lib/shareReceipt";
import { useNetworkStatus } from "../../lib/useNetworkStatus";
import { uncollectCustomerOnlineOrOffline } from "../agentSync";
import { CollectionModal } from "../CollectionModal";
import { OfflineSyncInspector } from "../components/OfflineSyncInspector";
import { formatCustomerAddress, useAgentCustomerStore } from "../stores/agentCustomerStore";
import { useAgentCollectionStore } from "../stores/agentCollectionStore";



type Props = {

  onQueueChange: () => void;

  onSync: () => void;

  syncing: boolean;

  pendingCount: number;

};



type CollectTab = "not_collected" | "collected";



function formatTotal(amount: number): string {

  if (amount === 0) {

    return "—";

  }

  return `GHS ${formatAccountAmount(amount)}`;

}



export function AgentCollectPage({ onQueueChange, onSync, syncing, pendingCount }: Props) {

  const { online } = useNetworkStatus();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [companyName, setCompanyName] = useState(user?.tenantName ?? "");

  useEffect(() => {
    let cancelled = false;
    void getCompanyProfile()
      .then((profile) => {
        if (!cancelled && profile.name.trim()) {
          setCompanyName(profile.name);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  function openTallySheet(kind: "print" | "download") {
    const options = {
      companyName: companyName || user?.tenantName,
      mobilizerName: user?.fullName || user?.email || ""
    };
    try {
      if (kind === "print") {
        printDailyTallySheet(options);
      } else {
        downloadDailyTallySheet(options);
        showToast("Daily tally sheet downloaded", "success");
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not open the tally sheet", "error");
    }
  }


  const customers = useAgentCustomerStore((s) => s.customers);

  const hydrated = useAgentCustomerStore((s) => s.hydrated);

  const [tab, setTab] = useState<CollectTab>("not_collected");
  const [dormantOnly, setDormantOnly] = useState(false);

  const [query, setQuery] = useState("");

  const [selected, setSelected] = useState<Customer | null>(null);

  const [modalOpen, setModalOpen] = useState(false);

  const [topUpMode, setTopUpMode] = useState(false);
  const [confirmUncollectId, setConfirmUncollectId] = useState<string | null>(null);
  const [uncollectingId, setUncollectingId] = useState<string | null>(null);



  const customerIds = useAgentCollectionStore((s) => s.customerIds);

  const items = useAgentCollectionStore((s) => s.items);

  const totalAmount = useAgentCollectionStore((s) => s.totalAmount);

  const batchSequence = useAgentCollectionStore((s) => s.batchSequence);

  const batchStatus = useAgentCollectionStore((s) => s.batchStatus);

  const postedTotalToday = useAgentCollectionStore((s) => s.postedTotalToday);

  const combinedTotalToday = useAgentCollectionStore((s) => s.combinedTotalToday);

  const sameDayCreditsByCustomer = useAgentCollectionStore((s) => s.sameDayCreditsByCustomer);
  const simplifiedKycRoomByCustomer = useAgentCollectionStore((s) => s.simplifiedKycRoomByCustomer);
  const dormantDaysByCustomer = useAgentCollectionStore((s) => s.dormantDaysByCustomer);

  const unlockReason = useAgentCollectionStore((s) => s.unlockReason);

  const loadingCollections = useAgentCollectionStore((s) => s.loading);

  const canRecordCollections = useAgentCollectionStore((s) => s.canRecordCollections);
  const pendingLocalIds = useAgentCollectionStore((s) => s.pendingLocalIds);
  const refreshToday = useAgentCollectionStore((s) => s.refreshToday);

  const markCollected = useAgentCollectionStore((s) => s.markCollected);



  useEffect(() => {

    if (online) {

      void refreshToday();

    }

  }, [refreshToday, online]);

  const refreshCustomers = useAgentCustomerStore((s) => s.refreshSilent);

  useEffect(() => {
    if (!online || items.length === 0) {
      return;
    }
    const known = new Set(customers.map((c) => c.id));
    if (items.some((i) => !known.has(i.customerId))) {
      void refreshCustomers();
    }
  }, [online, items, customers, refreshCustomers]);



  const activeCustomers = useMemo(

    () => customers.filter((c) => c.status === "active"),

    [customers]

  );



  const collectedSet = useMemo(() => new Set(customerIds), [customerIds]);



  const notCollectedBase = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeCustomers
      .filter((c) => !collectedSet.has(c.id))
      .filter((c) => {
        if (!q) {
          return true;
        }
        return (
          c.fullName.toLowerCase().includes(q) ||
          c.phone.includes(q) ||
          (c.accountNumber?.toLowerCase().includes(q) ?? false) ||
          (c.location?.toLowerCase().includes(q) ?? false)
        );
      });
  }, [activeCustomers, collectedSet, query]);

  const dormantNotCollectedCount = useMemo(
    () => notCollectedBase.filter((c) => (dormantDaysByCustomer[c.id] ?? 0) >= 7).length,
    [notCollectedBase, dormantDaysByCustomer]
  );

  const notCollected = useMemo(() => {
    if (!dormantOnly) {
      return notCollectedBase;
    }
    return notCollectedBase
      .filter((c) => (dormantDaysByCustomer[c.id] ?? 0) >= 7)
      .sort((a, b) => (dormantDaysByCustomer[b.id] ?? 0) - (dormantDaysByCustomer[a.id] ?? 0));
  }, [notCollectedBase, dormantOnly, dormantDaysByCustomer]);

  useEffect(() => {
    if (dormantOnly && dormantNotCollectedCount === 0) {
      setDormantOnly(false);
    }
  }, [dormantOnly, dormantNotCollectedCount]);



  const collectedCustomers = useMemo(() => {

    const byId = new Map(activeCustomers.map((c) => [c.id, c]));
    const allById = new Map(customers.map((c) => [c.id, c]));

    const q = query.trim().toLowerCase();

    return items

      .map((item) => {

        const customer = byId.get(item.customerId) ?? allById.get(item.customerId) ?? null;

        return {
          customer,
          customerId: item.customerId,
          fullName: customer?.fullName?.trim() || item.customerName?.trim() || "Customer",
          phone: customer?.phone ?? item.customerPhone ?? "",
          accountNumber: customer?.accountNumber ?? item.accountNumber,
          item
        };

      })

      .filter((row) => {

        if (!q) {

          return true;

        }

        return (

          row.fullName.toLowerCase().includes(q) ||

          row.phone.includes(q) ||

          (row.accountNumber?.toLowerCase().includes(q) ?? false)

        );

      });

  }, [activeCustomers, customers, items, query]);



  function openCollection(customer: Customer, topUp: boolean) {

    setSelected(customer);

    setTopUpMode(topUp);

    setModalOpen(true);

  }



  async function handleShareReceipt(row: {
    fullName: string;
    phone: string;
    accountNumber?: string;
    item: { amount: number; entryCount?: number; createdAt: string };
  }) {
    const text = buildCollectionReceiptText({
      companyName: companyName || user?.tenantName,
      customerName: row.fullName,
      accountNumber: row.accountNumber,
      amount: row.item.amount,
      paymentCount: row.item.entryCount,
      recordedAt: row.item.createdAt,
      agentName: user?.fullName || user?.email || undefined,
      batchStatus
    });
    try {
      const outcome = await shareCustomerText({
        title: `Collection receipt — ${row.fullName}`,
        text,
        phone: row.phone
      });
      if (outcome === "shared") {
        showToast("Receipt shared", "success");
      } else if (outcome === "whatsapp") {
        showToast("Opened WhatsApp receipt", "success");
      } else if (outcome === "copied") {
        showToast("Receipt copied to clipboard", "success");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not share receipt", "error");
    }
  }

  async function handleConfirmUncollect(row: {
    customerId: string;
    fullName: string;
    item: { amount: number };
  }) {
    if (uncollectingId) {
      return;
    }
    setUncollectingId(row.customerId);
    try {
      await uncollectCustomerOnlineOrOffline(row.customerId, row.item.amount);
      setConfirmUncollectId(null);
      onQueueChange();
      showToast(`Removed ${formatTotal(row.item.amount)} for ${row.fullName}`, "info");
    } catch (error) {
      showToast(toUserFacingError(error, "Could not uncollect customer"), "error");
    } finally {
      setUncollectingId(null);
    }
  }

  function handleSaved(customer: Customer, amount: number, mode?: "online" | "offline") {
    if (mode === "offline") {
      markCollected(customer.id, amount);
    }
    onQueueChange();
  }



  const moreActions = [
    {
      label: "Print tally sheet",
      onClick: () => openTallySheet("print")
    },
    {
      label: "Download tally sheet",
      onClick: () => openTallySheet("download")
    },
    {
      label: loadingCollections ? "Refreshing…" : "Refresh collections",
      onClick: () => {
        if (online && !loadingCollections) {
          void refreshToday();
        }
      }
    }
  ];

  const pendingHint =
    pendingCount > 0
      ? `${pendingCount} waiting to sync`
      : online
        ? "Up to date"
        : "Saved on this device";

  return (
    <div className="agent-page">
      <div className="agent-page-head agent-page-head--clean">
        <div>
          <h2>Daily collection</h2>
          <p className="muted agent-page-sub">
            Today&apos;s total:{" "}
            <strong>
              {formatTotal(postedTotalToday > 0 ? combinedTotalToday : totalAmount)}
            </strong>
            <span className="agent-page-sub__sep" aria-hidden>
              ·
            </span>
            <span className={online ? undefined : "agent-page-sub--warn"}>
              {syncing ? "Syncing…" : pendingHint}
            </span>
          </p>
        </div>
        <RowActionsMenu items={moreActions} ariaLabel="Collection actions" />
      </div>

      {batchSequence >= 2 ? (
        <article className="card agent-extra-batch-banner" role="status">
          <div className="agent-extra-batch-banner__head">
            <span className="status-pill status-pill--pending">Batch #{batchSequence} · Extra batch</span>
            {batchStatus === "posted" ? (
              <span className="status-pill status-pill--active">Posted</span>
            ) : batchStatus === "pending_approval" ? (
              <span className="status-pill status-pill--pending">Awaiting approval</span>
            ) : (
              <span className="status-pill status-pill--active">Open</span>
            )}
          </div>
          <p className="muted">
            {batchStatus === "posted"
              ? `Batch #${batchSequence} has been posted. Combined total for today: ${formatTotal(combinedTotalToday)}.`
              : `Your coordinator unlocked Batch #${batchSequence} for today. Earlier batch(es) already posted: ${formatTotal(postedTotalToday)}. Current Batch #${batchSequence}: ${formatTotal(totalAmount)}.`}
          </p>
          {unlockReason ? <p className="muted">Reason: {unlockReason}</p> : null}
        </article>
      ) : null}

      <OfflineSyncInspector />

      <label className="field agent-search-field">

        <span>Search</span>

        <input

          type="search"

          value={query}

          onChange={(e) => setQuery(e.target.value)}

          placeholder="Name, phone, account #"

        />

      </label>



      <div className="agent-filter-tabs" role="tablist">

        <button

          type="button"

          role="tab"

          aria-selected={tab === "not_collected"}

          className={`agent-filter-tab${tab === "not_collected" ? " active" : ""}`}

          onClick={() => setTab("not_collected")}

        >

          Not collected ({notCollectedBase.length})

        </button>

        <button

          type="button"

          role="tab"

          aria-selected={tab === "collected"}

          className={`agent-filter-tab${tab === "collected" ? " active" : ""}`}

          onClick={() => setTab("collected")}

        >

          Collected ({collectedCustomers.length})

        </button>

      </div>

      {tab === "not_collected" && dormantNotCollectedCount > 0 ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.4rem",
            flexWrap: "wrap",
            marginBottom: "0.5rem"
          }}
        >
          <button
            type="button"
            className={`button ${dormantOnly ? "secondary" : ""}`}
            style={{ padding: "0.3rem 0.65rem", fontSize: "0.78rem" }}
            onClick={() => setDormantOnly(false)}
          >
            All ({notCollectedBase.length})
          </button>
          <button
            type="button"
            className={`button ${dormantOnly ? "" : "secondary"}`}
            style={{ padding: "0.3rem 0.65rem", fontSize: "0.78rem" }}
            onClick={() => setDormantOnly(true)}
          >
            Dormant 7d+ ({dormantNotCollectedCount})
          </button>
        </div>
      ) : null}



      <div className="agent-list">

        {tab === "not_collected" ? (

          notCollected.length === 0 ? (

            <p className="muted">

              {hydrated

                ? collectedSet.size >= activeCustomers.length

                  ? "All active customers collected for today."

                  : "No customers match your search."

                : "Loading customers…"}

            </p>

          ) : (

            notCollected.map((customer) => {
              const sameDayCredit = sameDayCreditsByCustomer[customer.id];
              const kycRoom = simplifiedKycRoomByCustomer[customer.id];
              const dormantDays = dormantDaysByCustomer[customer.id] ?? 0;
              // Only show the "Already credited" card banner for credits on THIS customer's own account.
              // Cross-account phone matches are checked inside CollectionModal only if the same amount is entered.
              const directEntries = (sameDayCredit?.entries ?? []).filter(
                (entry) => entry.source !== "cross_account"
              );
              const directTotal =
                Math.round(directEntries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
              const creditKind = directEntries[0]?.source;
              const creditKindLabel =
                creditKind === "initial_deposit"
                  ? "Initial deposit"
                  : creditKind === "counter_deposit"
                    ? "Counter deposit"
                    : "Earlier batch";
              return (
                <button
                  type="button"
                  key={customer.id}
                  className="agent-list-item agent-list-item--button agent-customer-card"
                  onClick={() => openCollection(customer, false)}
                >
                  <div className="agent-customer-card-head">
                    <strong>{customer.fullName}</strong>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                      {dormantDays >= 7 ? (
                        <span
                          className="status-pill status-pill--dormant"
                          style={{ fontSize: "0.7rem", padding: "0.14rem 0.45rem" }}
                          title={`No deposit recorded in ${dormantDays} days`}
                        >
                          Dormant · {dormantDays}d
                        </span>
                      ) : null}
                      <span className="agent-collect-cta-pill">Collect</span>
                    </div>
                  </div>
                  {directEntries.length > 0 && directTotal > 0 ? (
                    <div
                      role="status"
                      style={{
                        margin: "0.35rem 0 0.25rem",
                        padding: "0.3rem 0.55rem",
                        borderRadius: "6px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        background: "var(--warning-soft)",
                        border: "1px solid color-mix(in srgb, var(--warning) 40%, transparent)",
                        color: "var(--warning)",
                        textAlign: "left"
                      }}
                    >
                      Already credited GHS {formatAccountAmount(directTotal)} today (
                      {creditKindLabel}) — do not re-enter
                    </div>
                  ) : null}
                  {kycRoom ? (
                    <div
                      role="status"
                      style={{
                        margin: "0.3rem 0 0.2rem",
                        padding: "0.28rem 0.52rem",
                        borderRadius: "6px",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                        background:
                          kycRoom.remaining <= 0
                            ? "color-mix(in srgb, var(--danger) 10%, transparent)"
                            : "var(--warning-soft)",
                        border:
                          kycRoom.remaining <= 0
                            ? "1px solid color-mix(in srgb, var(--danger) 35%, transparent)"
                            : "1px solid color-mix(in srgb, var(--warning) 35%, transparent)",
                        color: kycRoom.remaining <= 0 ? "var(--danger)" : "var(--warning)",
                        textAlign: "left"
                      }}
                    >
                      {kycRoom.remaining <= 0
                        ? `Tier 1 KYC cap reached (GHS ${formatAccountAmount(kycRoom.cap)}) — Ghana Card needed`
                        : `Tier 1 KYC · GHS ${formatAccountAmount(kycRoom.remaining)} left before cap (${kycRoom.pctUsed}% used)`}
                    </div>
                  ) : null}
                  <p className="agent-customer-location">
                    <span aria-hidden>📍</span> {formatCustomerAddress(customer)}
                  </p>
                  <p className="muted">
                    {customer.accountNumber ?? "No account #"} · GHS{" "}
                    {formatAccountAmount(customer.dailyContributionAmount)}
                    {customer.accountType === "meba_daakye" ? " planned" : "/day"}
                  </p>
                </button>
              );
            })

          )

        ) : collectedCustomers.length === 0 ? (

          <p className="muted">No collections recorded today yet.</p>

        ) : (

          collectedCustomers.map((row) => {
            const { customer, customerId, fullName, accountNumber, item } = row;
            const paymentCount = item.entryCount ?? 1;

            const displayAcct = customer?.accountNumber ?? accountNumber;
            const displayAddr = customer ? formatCustomerAddress(customer) : "";
            const timeLabel = new Date(item.createdAt).toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit"
            });

            const canEditThisRow =
              canRecordCollections() || pendingLocalIds.includes(customerId);
            const isConfirmingUncollect = confirmUncollectId === customerId;
            const isUncollecting = uncollectingId === customerId;
            const collectedBoxHint =
              customer &&
              item.amount > 0 &&
              customer.dailyContributionAmount > 0 &&
              (!customer.accountType || customer.accountType === "susu")
                ? formatSusuPaymentBoxHint(item.amount, customer.dailyContributionAmount)
                : null;

            return (
              <article key={customerId} className="agent-list-item agent-customer-card agent-collected-card">
                <div className="agent-collected-card__head">
                  <div className="agent-collected-card__identity">
                    <strong className="agent-collected-card__name">{fullName}</strong>
                    <p className="agent-collected-card__meta">
                      {displayAcct ? (
                        <span className="agent-collected-card__acct">{displayAcct}</span>
                      ) : null}
                      {displayAcct && displayAddr ? (
                        <span className="agent-collected-card__dot" aria-hidden>
                          ·
                        </span>
                      ) : null}
                      {displayAddr ? (
                        <span className="agent-collected-card__addr">
                          <span aria-hidden>📍</span> {displayAddr}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <span className="status-pill status-pill--active agent-collected-card__pill">
                    Collected
                  </span>
                </div>

                <div className="agent-collected-card__footer">
                  <div className="agent-collected-card__summary-row">
                    <strong className="agent-collected-card__amount">
                      {item.amount > 0 ? formatTotal(item.amount) : "—"}
                    </strong>
                    <span className="muted agent-collected-card__time">
                      {paymentCount > 1 ? `${paymentCount} payments · ` : ""}
                      {timeLabel}
                    </span>
                  </div>
                  {collectedBoxHint ? (
                    <p className="susu-box-hint">{collectedBoxHint}</p>
                  ) : null}

                  {isConfirmingUncollect ? (
                    <div className="agent-collected-card__confirm" role="alert">
                      <span className="agent-collected-card__confirm-text">
                        Remove {item.amount > 0 ? formatTotal(item.amount) : "collection"}?
                      </span>
                      <div className="agent-collected-card__confirm-btns">
                        <button
                          type="button"
                          className="agent-collected-chip"
                          disabled={isUncollecting}
                          onClick={() => setConfirmUncollectId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="agent-collected-chip agent-collected-chip--danger-solid"
                          disabled={isUncollecting}
                          onClick={() => void handleConfirmUncollect(row)}
                        >
                          {isUncollecting ? "Removing…" : "Uncollect"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="agent-collected-card__actions">
                      {customer && canEditThisRow ? (
                        <button
                          type="button"
                          className="agent-collected-chip agent-collected-chip--primary"
                          onClick={() => openCollection(customer, true)}
                        >
                          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
                            <path
                              d="M8 3.2v9.6M3.2 8h9.6"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                            />
                          </svg>
                          <span>Top up</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="agent-collected-chip"
                        onClick={() => void handleShareReceipt(row)}
                        aria-label={`Share receipt for ${fullName}`}
                        title="Share collection receipt"
                      >
                        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
                          <path
                            d="M11 2.5h2.5V5M13.5 2.5L7.5 8.5M12.5 8.8v3.7a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3.7"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span>Share</span>
                      </button>
                      {canEditThisRow ? (
                        <button
                          type="button"
                          className="agent-collected-chip agent-collected-chip--danger"
                          onClick={() => setConfirmUncollectId(customerId)}
                          aria-label={`Uncollect ${fullName}`}
                          title="Remove this mistaken collection"
                        >
                          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
                            <path
                              d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                            />
                          </svg>
                          <span>Uncollect</span>
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>
              </article>
            );
          })

        )}

      </div>



      <CollectionModal

        open={modalOpen}

        customer={selected}

        topUp={topUpMode}

        priorAmount={

          selected ? (items.find((i) => i.customerId === selected.id)?.amount ?? 0) : 0

        }

        onClose={() => setModalOpen(false)}

        onSaved={(customer, amount, mode) => {
          if (customer) {
            handleSaved(customer, amount, mode);
          }
        }}

      />

    </div>

  );

}

