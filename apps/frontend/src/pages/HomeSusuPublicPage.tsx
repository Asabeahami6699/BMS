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
      <main className="home-susu-public">
        <article className="card">
          <h1>Home Susu</h1>
          <p>{error}</p>
        </article>
      </main>
    );
  }

  if (!view) {
    return (
      <main className="home-susu-public">
        <p className="muted">Loading…</p>
      </main>
    );
  }

  return (
    <main className="home-susu-public">
      <article className="card">
        <p className="muted">Home Susu</p>
        <h1>{view.groupName}</h1>
        <p>
          Hello <strong>{view.yourName}</strong> — you are position {view.yourPosition}.
        </p>
        <p>
          Contribution GHS {formatAccountAmount(view.contributionAmount)} {HOME_SUSU_FREQUENCY_LABELS[view.frequency]}.
          Pot GHS {formatAccountAmount(view.expectedPot)}.
        </p>
        {view.cycleStatus === "none" ? (
          <p className="muted">No cycle is collecting yet.</p>
        ) : (
          <p>
            Cycle {view.cycleNumber}: {view.paidCount}/{view.memberCount} paid.
            {view.payoutRecipientName ? ` This round pays ${view.payoutRecipientName}.` : ""}
          </p>
        )}
        <p className={view.youHavePaid ? "home-susu-you-paid" : "home-susu-you-due"}>
          {view.youHavePaid ? "You have paid this cycle." : "Your contribution is still due."}
        </p>
        <ul className="home-susu-members">
          {view.members.map((m) => (
            <li key={m.position} className="home-susu-member">
              <span>
                {m.position}. {m.displayName}
                {m.isYou ? " (you)" : ""}
              </span>
              <span>{m.paid ? "Paid" : "Due"}</span>
            </li>
          ))}
        </ul>
      </article>
    </main>
  );
}
