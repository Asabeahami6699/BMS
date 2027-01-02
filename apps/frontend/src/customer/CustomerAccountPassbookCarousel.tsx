import { useEffect, useMemo, useRef, useState } from "react";
import type { SusuCustomerPassbook, SusuPassbookCard } from "@bms/shared";
import { customerMoney } from "./customerAccountFormat";

type Props = {
  susu: SusuCustomerPassbook;
  amountsHidden: boolean;
};

function cardStatus(card: SusuPassbookCard): string {
  if (card.cancelled) return "Cancelled";
  if (card.status === "open") return "Open";
  if (card.status === "matured") return "Matured";
  return card.status.replace(/_/g, " ");
}

export function CustomerAccountPassbookCarousel({ susu, amountsHidden }: Props) {
  const cards = useMemo(
    () => [...susu.cards].sort((a, b) => a.cycleNumber - b.cycleNumber),
    [susu.cards]
  );
  const railRef = useRef<HTMLDivElement>(null);
  const startKey = String(susu.activeCardNumber || cards[cards.length - 1]?.cycleNumber || 1);
  const [activeKey, setActiveKey] = useState(startKey);

  useEffect(() => {
    setActiveKey(startKey);
    const rail = railRef.current;
    const current = rail?.querySelector<HTMLElement>(`[data-card-key="${startKey}"]`);
    if (rail && current) {
      rail.scrollTo({ left: current.offsetLeft - 16, behavior: "auto" });
    }
  }, [startKey]);

  function handleScroll() {
    const rail = railRef.current;
    if (!rail) {
      return;
    }
    const midpoint = rail.scrollLeft + rail.clientWidth / 2;
    let nearest = cards[0];
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const card of cards) {
      const node = rail.querySelector<HTMLElement>(`[data-card-key="${card.cycleNumber}"]`);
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
    if (nearest) {
      setActiveKey(String(nearest.cycleNumber));
    }
  }

  if (cards.length === 0) {
    return <p className="cust-empty">No passbook cards yet.</p>;
  }

  return (
    <div className="cust-passbook-carousel">
      <div ref={railRef} className="cust-passbook-rail" onScroll={handleScroll}>
        {cards.map((card) => (
          <article
            key={card.cycleNumber}
            data-card-key={card.cycleNumber}
            className={`cust-panel cust-passbook-card${
              String(card.cycleNumber) === activeKey ? " is-current" : ""
            }`}
          >
            <div className="cust-panel__head">
              <h2>Card {card.cycleNumber}</h2>
              <span>
                {card.checkedBoxes}/{card.cycleDays || susu.cycleDays} boxes
              </span>
            </div>
            <p className="cust-passbook-meta">
              {cardStatus(card)}
              {" · "}
              Daily {customerMoney(card.dailyContributionAmount || susu.dailyContributionAmount, amountsHidden)}
              {!amountsHidden && card.partialBoxNumber
                ? ` · Box ${card.partialBoxNumber} has ${customerMoney(card.partialBoxAmount)}`
                : ""}
            </p>
            <div className="cust-boxes" aria-label={`Susu boxes for card ${card.cycleNumber}`}>
              {card.boxes.map((box) => (
                <span
                  key={box.boxNumber}
                  className={`cust-box cust-box--${box.status}`}
                  title={`Box ${box.boxNumber}`}
                >
                  {box.boxNumber}
                </span>
              ))}
            </div>
          </article>
        ))}
      </div>
      <div className="cust-passbook-dots" aria-hidden>
        {cards.map((card) => (
          <span
            key={card.cycleNumber}
            className={String(card.cycleNumber) === activeKey ? "is-active" : ""}
          />
        ))}
      </div>
      <p className="cust-passbook-hint">Swipe left to see every card</p>
    </div>
  );
}
