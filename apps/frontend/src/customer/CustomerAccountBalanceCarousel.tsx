import { useEffect, useMemo, useRef, useState } from "react";
import type { CustomerAccountChoice, CustomerAccountHome } from "@bms/shared";
import { customerAccountTypeLabel, customerMoney } from "./customerAccountFormat";

const PRODUCT_TYPES = ["susu", "savings", "meba_daakye"] as const;

type CardModel = {
  key: string;
  accountType: string;
  account?: CustomerAccountChoice;
};

type Props = {
  home: CustomerAccountHome;
  switching?: boolean;
  onShowBalance: () => void;
  onHideBalance: () => void;
  onSwitchAccount: (customerId: string) => void;
};

function normalizeType(accountType?: string): string {
  return accountType && accountType !== "group" ? accountType : accountType === "group" ? "group" : "susu";
}

function buildCards(home: CustomerAccountHome): CardModel[] {
  const linked = home.linkedAccounts?.length
    ? home.linkedAccounts
    : [
        {
          id: home.id,
          fullName: home.fullName,
          accountNumber: home.accountNumber,
          accountType: home.accountType
        }
      ];
  const used = new Set<string>();
  const cards: CardModel[] = PRODUCT_TYPES.map((accountType) => {
    const account =
      linked.find((row) => normalizeType(row.accountType) === accountType && !used.has(row.id)) ??
      (normalizeType(home.accountType) === accountType
        ? {
            id: home.id,
            fullName: home.fullName,
            accountNumber: home.accountNumber,
            accountType: home.accountType
          }
        : undefined);
    if (account) {
      used.add(account.id);
    }
    return { key: account?.id ?? `missing-${accountType}`, accountType, account };
  });
  for (const account of linked) {
    if (!used.has(account.id)) {
      cards.push({
        key: account.id,
        accountType: normalizeType(account.accountType),
        account
      });
    }
  }
  return cards;
}

export function CustomerAccountBalanceCarousel({
  home,
  switching = false,
  onShowBalance,
  onHideBalance,
  onSwitchAccount
}: Props) {
  const cards = useMemo(() => buildCards(home), [home]);
  const railRef = useRef<HTMLDivElement>(null);
  const switchingRef = useRef(false);
  const scrollTimer = useRef(0);
  const [activeKey, setActiveKey] = useState(home.id);
  const hidden = !home.balanceVisible;
  const locked = Math.max(0, (home.accountBalance ?? 0) - (home.withdrawableBalance ?? 0));

  useEffect(() => {
    setActiveKey(home.id);
    const rail = railRef.current;
    const current = rail?.querySelector<HTMLElement>(`[data-card-key="${home.id}"]`);
    if (rail && current) {
      rail.scrollTo({ left: current.offsetLeft - 16, behavior: "smooth" });
    }
  }, [home.id]);

  function settleOnCard(card: CardModel) {
    setActiveKey(card.key);
    if (!card.account || card.account.id === home.id || switchingRef.current) {
      return;
    }
    switchingRef.current = true;
    onSwitchAccount(card.account.id);
  }

  function nearestCard(): CardModel | undefined {
    const rail = railRef.current;
    if (!rail) {
      return cards[0];
    }
    const midpoint = rail.scrollLeft + rail.clientWidth / 2;
    let nearest = cards[0];
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const card of cards) {
      const node = rail.querySelector<HTMLElement>(`[data-card-key="${card.key}"]`);
      if (!node) {
        continue;
      }
      const center = node.offsetLeft + node.offsetWidth / 2;
      const distance = Math.abs(center - midpoint);
      if (distance < nearestDistance) {
        nearest = card;
        nearestDistance = distance;
      }
    }
    return nearest;
  }

  function handleScroll() {
    const nearest = nearestCard();
    if (nearest) {
      setActiveKey(nearest.key);
    }
    window.clearTimeout(scrollTimer.current);
    scrollTimer.current = window.setTimeout(() => {
      const settled = nearestCard();
      if (settled) {
        settleOnCard(settled);
      }
    }, 140);
  }

  useEffect(() => {
    switchingRef.current = switching;
  }, [switching]);

  return (
    <div className="cust-balance-carousel">
      <div
        ref={railRef}
        className="cust-balance-rail"
        onScroll={handleScroll}
      >
        {cards.map((card) => {
          const current = card.account?.id === home.id;
          const opened = Boolean(card.account);
          return (
            <article
              key={card.key}
              data-card-key={card.key}
              className={`cust-balance-card cust-balance-card--${card.accountType}${
                current ? " is-current" : ""
              }${opened ? "" : " is-empty"}`}
            >
              <div className="cust-balance-card__acct">
                <strong>{customerAccountTypeLabel(card.accountType)} Account</strong>
                <span>
                  {opened
                    ? card.account?.accountNumber || "Pending account"
                    : "Not opened on this number"}
                </span>
              </div>
              {opened ? (
                <>
                  {current && !hidden ? (
                    <>
                      <div className="cust-balance-card__top">
                        <span>Available balance</span>
                        <button type="button" onClick={onHideBalance}>
                          Hide
                        </button>
                      </div>
                      <strong className="cust-balance-card__amount">
                        {customerMoney(home.accountBalance)}
                      </strong>
                      <div className="cust-balance-card__row">
                        <span>Withdrawable {customerMoney(home.withdrawableBalance)}</span>
                        {locked > 0 ? <span>Locked {customerMoney(locked)}</span> : null}
                      </div>
                      {locked > 0 ? (
                        <p className="cust-balance-card__lock-note">
                          Locked money stays on the account for susu opening or a loan hold.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className="cust-balance-card__locked">
                      {current ? "Enter your PIN to see this balance." : "Open this account to see its balance."}
                    </p>
                  )}
                  {current && hidden ? (
                    <button type="button" className="cust-balance-card__show" onClick={onShowBalance}>
                      Show my balance
                    </button>
                  ) : null}
                  {!current ? (
                    <button
                      type="button"
                      className="cust-balance-card__show"
                      disabled={switching}
                      onClick={() => card.account && onSwitchAccount(card.account.id)}
                    >
                      {switching ? "Opening…" : "Open this account"}
                    </button>
                  ) : null}
                </>
              ) : (
                <p className="cust-balance-card__empty">
                  This number does not have a {customerAccountTypeLabel(card.accountType)} account yet.
                </p>
              )}
            </article>
          );
        })}
      </div>
      <div className="cust-balance-dots" aria-hidden>
        {cards.map((card) => (
          <span key={card.key} className={card.key === activeKey ? "is-active" : ""} />
        ))}
      </div>
      <p className="cust-balance-hint">Swipe left for Savings and Meba Daakye</p>
    </div>
  );
}
