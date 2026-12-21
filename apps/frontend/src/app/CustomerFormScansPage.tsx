import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { AppRole, Customer } from "./api";
import { CustomerFormScansPanel } from "./CustomerFormScansPanel";
import { useCustomerFormScansLiveSync } from "./hooks/useCustomerFormScansLiveSync";
import { useCustomersLiveSync } from "./hooks/useCustomersLiveSync";
import { useCustomerFormScansStore } from "./stores/customerFormScansStore";
import { useCustomersStore } from "./stores/customersStore";

type Props = { role: AppRole };

function canManageForms(role: AppRole): boolean {
  return role === "admin" || role === "super_admin" || role === "coordinator";
}

export function CustomerFormScansPage({ role }: Props) {
  const allowed = canManageForms(role);
  useCustomersLiveSync(allowed);
  useCustomerFormScansLiveSync(allowed);

  const customers = useCustomersStore(useShallow((s) => s.customers));
  const customersLoading = useCustomersStore((s) => s.loading);
  const scans = useCustomerFormScansStore((s) => s.scans);
  const scansError = useCustomerFormScansStore((s) => s.error);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");

  const scanCountByCustomer = useMemo(() => {
    const counts = new Map<string, number>();
    for (const scan of scans) {
      counts.set(scan.customerId, (counts.get(scan.customerId) ?? 0) + 1);
    }
    return counts;
  }, [scans]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = customers.filter((customer) => customer.status !== "rejected");
    if (!needle) {
      return rows.slice(0, 40);
    }
    return rows
      .filter((customer) =>
        [customer.fullName, customer.phone, customer.accountNumber, customer.id]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(needle))
      )
      .slice(0, 40);
  }, [customers, query]);

  const selected = customers.find((customer) => customer.id === selectedId) ?? null;

  if (!allowed) {
    return (
      <article className="card">
        <h2>Customer forms</h2>
        <p className="muted">Only coordinators and admins can store filled customer forms.</p>
      </article>
    );
  }

  return (
    <div className="form-scan-page">
      <header className="form-scan-page__hero">
        <div>
          <p className="analytics-dash__eyebrow">Customer records</p>
          <h1>Customer forms</h1>
          <p className="muted">
            Scan or photograph a filled registration form, store a light copy, then download or print
            it when needed.
          </p>
        </div>
      </header>

      {scansError ? <p className="overview-error">{scansError}</p> : null}

      <div className="form-scan-page__layout">
        <section className="card form-scan-page__picker">
          <label className="field">
            <span>Find customer</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name, phone, or account number"
            />
          </label>
          {customersLoading && customers.length === 0 ? (
            <p className="muted">Loading customers…</p>
          ) : filtered.length === 0 ? (
            <p className="muted">No customers match that search.</p>
          ) : (
            <ul className="form-scan-customer-list">
              {filtered.map((customer: Customer) => {
                const count = scanCountByCustomer.get(customer.id) ?? 0;
                return (
                  <li key={customer.id}>
                    <button
                      type="button"
                      className={`form-scan-customer${selectedId === customer.id ? " is-active" : ""}`}
                      onClick={() => setSelectedId(customer.id)}
                    >
                      <strong>{customer.fullName}</strong>
                      <span className="muted">
                        {customer.accountNumber ?? customer.phone}
                        {count > 0 ? ` · ${count} page${count === 1 ? "" : "s"}` : " · No form yet"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="card form-scan-page__detail">
          {selected ? (
            <CustomerFormScansPanel customer={selected} />
          ) : (
            <p className="muted">Choose a customer to scan, store, download, or print their filled form.</p>
          )}
        </section>
      </div>
    </div>
  );
}
