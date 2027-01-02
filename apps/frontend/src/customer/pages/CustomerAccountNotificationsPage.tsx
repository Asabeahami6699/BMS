import { customerWhen } from "../customerAccountFormat";
import { CustomerCallOffice } from "../CustomerCallOffice";
import { useCustomerAccountStore } from "../stores/customerAccountStore";

function minutesSince(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 60_000;
}

export function CustomerAccountNotificationsPage() {
  const notifications = useCustomerAccountStore((s) => s.notifications);
  const markNotificationsRead = useCustomerAccountStore((s) => s.markNotificationsRead);
  const unread = notifications.filter((item) => !item.readAt).length;

  return (
    <div className="cust-page">
      <section className="cust-page-head cust-alerts-head">
        <div>
          <p>Inbox</p>
          <h1>Notifications</h1>
        </div>
        {unread > 0 ? (
          <button type="button" onClick={() => void markNotificationsRead()}>
            Mark all read
          </button>
        ) : null}
      </section>
      {notifications.length === 0 ? (
        <p className="cust-empty">No notifications yet. Withdrawal and loan updates will land here.</p>
      ) : (
        <ul className="cust-alerts">
          {notifications.map((item) => {
            const paidMomo = item.kind === "withdrawal_paid";
            const overdue = paidMomo && minutesSince(item.createdAt) >= 10;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`cust-alert${item.readAt ? "" : " is-unread"}`}
                  onClick={() => {
                    if (!item.readAt) {
                      void markNotificationsRead(item.id);
                    }
                  }}
                >
                  <span className="cust-alert__dot" aria-hidden />
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.body}</p>
                    {paidMomo ? (
                      <small>
                        {overdue
                          ? "If the money has not arrived, call the office now."
                          : "If you do not receive the money within 10 minutes, call the office."}
                      </small>
                    ) : null}
                    <small>{customerWhen(item.createdAt)}</small>
                  </div>
                </button>
                {paidMomo ? <CustomerCallOffice /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
