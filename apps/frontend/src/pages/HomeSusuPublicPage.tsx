import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { formatAccountAmount, HOME_SUSU_FREQUENCY_LABELS, type HomeSusuPublicView } from "@bms/shared";
import { getHomeSusuPublicView } from "../app/api";
import { toUserFacingError } from "../lib/networkError";

export function HomeSusuPublicPage() {
  const { token = "" } = useParams();
  const [view, setView] = useState<HomeSusuPublicView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getHomeSusuPublicView(token)
      .then((data) => {
        if (!cancelled) {
          setView(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(toUserFacingError(err, "This tracking link is not valid."));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (error) {
    return (
      <main className="hs-public">
        <article className="hs-empty">
          <h1>Home Susu</h1>
          <p>{error}</p>
        </article>
      </main>
    );
  }

  if (!view) {
    return (
      <main className="hs-public">
        <p className="hs-panel__hint">Loading…</p>
      </main>
    );
  }

  const progress = view.memberCount > 0 ? Math.min(100, (view.paidCount / view.memberCount) * 100) : 0;

  return (
    <main className="hs-public">
      <header className="hs-hero hs-hero--public">
        <div className="hs-hero__glow" aria-hidden />
        <div className="hs-hero__content">
          <p className="hs-hero__eyebrow">Home Susu</p>
          <h1>{view.groupName}</h1>
          <p className="hs-hero__subtitle">
            GHS {formatAccountAmount(view.contributionAmount)} {HOME_SUSU_FREQUENCY_LABELS[view.frequency]} · pot GHS{" "}
            {formatAccountAmount(view.expectedPot)}
          </p>
        </div>
      </header>

      <article className={`hs-you ${view.youHavePaid ? "hs-you--paid" : "hs-you--due"}`}>
        <p>
          Hello <strong>{view.yourName}</strong>
        </p>
        <p>You are position {view.yourPosition}.</p>
        <strong>{view.youHavePaid ? "You have paid this cycle." : "Your contribution is still due."}</strong>
      </article>

      {view.cycleStatus === "none" ? (
        <p className="hs-panel__hint">No cycle is collecting yet.</p>
      ) : (
        <article className="hs-panel">
          <div className="hs-panel__head">
            <h2>Cycle {view.cycleNumber}</h2>
            <span>
              {view.paidCount}/{view.memberCount} paid
            </span>
          </div>
          {view.payoutRecipientName ? (
            <p className="hs-panel__hint">This round pays {view.payoutRecipientName}.</p>
          ) : null}
          <div className="hs-progress hs-progress--lg" aria-hidden>
            <span style={{ width: `${progress}%` }} />
          </div>
        </article>
      )}

      <ul className="hs-member-list">
        {view.members.map((m) => (
          <li key={m.position} className={`hs-member${m.paid ? " hs-member--paid" : ""}`}>
            <span className="hs-avatar hs-avatar--sm">{m.position}</span>
            <div className="hs-member__info">
              <strong>
                {m.displayName}
                {m.isYou ? " (you)" : ""}
              </strong>
            </div>
            <span className={`hs-chip ${m.paid ? "hs-chip--ok" : "hs-chip--due"}`}>{m.paid ? "Paid" : "Due"}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
