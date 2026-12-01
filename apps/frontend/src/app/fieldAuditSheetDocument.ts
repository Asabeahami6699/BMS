import { APP_BRAND_NAME, formatAccountAmount } from "@bms/shared";
import type { Customer, DormantSusuCustomerAlert } from "./api";
import { printHtmlDocument } from "./printHtml";
import type { CustomerAuditCheck } from "./stores/mobilizerAuditStore";

export type FieldAuditSheetRow = {
  customer: Customer;
  routeName?: string;
  dormant?: DormantSusuCustomerAlert;
  check?: CustomerAuditCheck;
};

export type FieldAuditSheetOptions = {
  companyName?: string;
  coordinatorName?: string;
  mobilizerName: string;
  branchName?: string;
  auditDate: string;
  scopeNote?: string;
  rows: FieldAuditSheetRow[];
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeCsvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(escapeCsvCell).join(",");
}

function parseBalance(raw?: string): number | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function checkStatusLabel(status?: CustomerAuditCheck["status"]): string {
  if (status === "matched") return "Match";
  if (status === "discrepancy") return "Discrepancy";
  if (status === "not_met") return "Not met";
  return "";
}

const SHEET_STYLES = `
  * { box-sizing: border-box; }
  html, body {
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  @page {
    size: A4 landscape;
    margin: 9mm;
  }
  body {
    font-family: "Segoe UI", Tahoma, Geneva, Verdana, sans-serif;
    font-size: 8.5pt;
    color: #0f172a;
    margin: 0;
    padding: 0;
    background: #fff;
  }
  .sheet-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    border-bottom: 2px solid #0f172a;
    padding-bottom: 6px;
    margin-bottom: 8px;
  }
  .sheet-company {
    margin: 0;
    font-size: 13pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sheet-title {
    margin: 2px 0 0;
    font-size: 9.5pt;
    font-weight: 600;
    color: #334155;
  }
  .sheet-date {
    text-align: right;
    font-size: 8.5pt;
    color: #334155;
  }
  .sheet-meta {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px 14px;
    margin-bottom: 8px;
    padding: 6px 8px;
    border: 1px solid #cbd5e1;
    border-radius: 4px;
    background: #f8fafc;
  }
  .sheet-meta div span {
    display: block;
    font-size: 7pt;
    text-transform: uppercase;
    color: #475569;
    letter-spacing: 0.03em;
  }
  .sheet-meta div strong {
    font-size: 8.8pt;
  }
  table.audit-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 8pt;
  }
  .audit-table th,
  .audit-table td {
    border: 1px solid #94a3b8;
    padding: 4px 5px;
    vertical-align: top;
    text-align: left;
  }
  .audit-table thead th {
    background: #e2e8f0;
    font-weight: 700;
    font-size: 7.4pt;
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .audit-table td.num,
  .audit-table th.num {
    text-align: right;
    white-space: nowrap;
  }
  .audit-table tr.is-dormant td {
    background: #fffbeb;
  }
  .audit-table tr.is-discrepancy td {
    background: #fef2f2;
  }
  .sub {
    display: block;
    font-size: 7.2pt;
    color: #475569;
  }
  .flag {
    display: inline-block;
    font-size: 6.8pt;
    font-weight: 700;
    padding: 1px 4px;
    border-radius: 3px;
    background: #fde68a;
    color: #92400e;
    margin-left: 3px;
  }
  .flag--err {
    background: #fecaca;
    color: #991b1b;
  }
  .flag--ok {
    background: #bbf7d0;
    color: #166534;
  }
  .signoff {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 18px;
    margin-top: 16px;
    page-break-inside: avoid;
  }
  .signoff-box {
    border-top: 1px solid #0f172a;
    padding-top: 4px;
    font-size: 7.8pt;
  }
  .signoff-box span {
    display: block;
    color: #475569;
    font-size: 7pt;
    margin-top: 2px;
  }
`;

export function buildFieldAuditSheetHtml(options: FieldAuditSheetOptions): string {
  const company = options.companyName?.trim() || APP_BRAND_NAME;
  const totalBalance = options.rows.reduce(
    (sum, r) => sum + (Number(r.customer.accountBalance ?? 0) || 0),
    0
  );
  const totalDaily = options.rows.reduce(
    (sum, r) => sum + (Number(r.customer.dailyContributionAmount ?? 0) || 0),
    0
  );
  const dormantCount = options.rows.filter((r) => Boolean(r.dormant)).length;

  const bodyRows = options.rows
    .map((item, idx) => {
      const c = item.customer;
      const sysBal = Number(c.accountBalance ?? 0) || 0;
      const pbBal = parseBalance(item.check?.passbookBalance);
      const variance = pbBal !== null ? pbBal - sysBal : null;
      const status = item.check?.status ?? "pending";
      const rowClass =
        status === "discrepancy"
          ? "is-discrepancy"
          : item.dormant
            ? "is-dormant"
            : "";

      const statusCell =
        status === "matched"
          ? `<span class="flag flag--ok">Match</span>`
          : status === "discrepancy"
            ? `<span class="flag flag--err">Discrepancy</span>`
            : status === "not_met"
              ? `<span class="flag">Not met</span>`
              : `&#9744; Match &nbsp; &#9744; Issue &nbsp; &#9744; Absent`;

      const locParts = [c.location?.trim(), c.houseNumber?.trim()].filter(Boolean);
      const dormantHtml = item.dormant
        ? `<span class="flag">${item.dormant.daysInactive}d inactive</span>`
        : "";

      return `
        <tr class="${rowClass}">
          <td class="num">${idx + 1}</td>
          <td>
            <strong>${escapeHtml(c.fullName)}</strong>${dormantHtml}
            <span class="sub">${escapeHtml(c.phone || "—")}</span>
          </td>
          <td>
            ${escapeHtml(c.accountNumber || "—")}
            <span class="sub">${escapeHtml((c.accountType ?? "").replace(/_/g, " "))}</span>
          </td>
          <td>
            ${escapeHtml(locParts.join(" · ") || "—")}
            ${item.routeName ? `<span class="sub">${escapeHtml(item.routeName)}</span>` : ""}
          </td>
          <td class="num">${escapeHtml(formatAccountAmount(c.dailyContributionAmount))}</td>
          <td class="num"><strong>${escapeHtml(formatAccountAmount(sysBal))}</strong></td>
          <td class="num">${pbBal !== null ? escapeHtml(formatAccountAmount(pbBal)) : ""}</td>
          <td class="num">${variance !== null ? escapeHtml(`${variance >= 0 ? "+" : ""}${formatAccountAmount(variance)}`) : ""}</td>
          <td>${statusCell}</td>
          <td>${escapeHtml(item.check?.note?.trim() ?? "")}</td>
        </tr>
      `;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Field Audit Sheet — ${escapeHtml(options.mobilizerName)}</title>
    <style>${SHEET_STYLES}</style>
  </head>
  <body>
    <header class="sheet-head">
      <div>
        <h1 class="sheet-company">${escapeHtml(company)}</h1>
        <p class="sheet-title">Coordinator–Mobilizer Joint Field Audit Verification Sheet</p>
      </div>
      <div class="sheet-date">
        <div><strong>Audit date:</strong> ${escapeHtml(options.auditDate)}</div>
        <div>Printed: ${escapeHtml(new Date().toLocaleString())}</div>
      </div>
    </header>

    <section class="sheet-meta">
      <div>
        <span>Mobilizer</span>
        <strong>${escapeHtml(options.mobilizerName)}</strong>
      </div>
      <div>
        <span>Branch / Scope</span>
        <strong>${escapeHtml(options.branchName || "All branches")}${options.scopeNote ? ` · ${escapeHtml(options.scopeNote)}` : ""}</strong>
      </div>
      <div>
        <span>Coordinator / Auditor</span>
        <strong>${escapeHtml(options.coordinatorName || "—")}</strong>
      </div>
      <div>
        <span>Roster Totals</span>
        <strong>${options.rows.length} customers · GHS ${escapeHtml(formatAccountAmount(totalBalance))} bal · GHS ${escapeHtml(formatAccountAmount(totalDaily))}/day${dormantCount > 0 ? ` · ${dormantCount} dormant` : ""}</strong>
      </div>
    </section>

    <table class="audit-table">
      <thead>
        <tr>
          <th class="num" style="width:26px">#</th>
          <th style="width:17%">Customer &amp; Phone</th>
          <th style="width:11%">Account</th>
          <th style="width:14%">Location / Route</th>
          <th class="num" style="width:7%">Daily</th>
          <th class="num" style="width:9%">System Bal</th>
          <th class="num" style="width:9%">Passbook Bal</th>
          <th class="num" style="width:8%">Variance</th>
          <th style="width:12%">Verification</th>
          <th>Remarks / Discrepancy Notes</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRows || `<tr><td colspan="10" style="text-align:center;padding:12px">No customers in this audit scope.</td></tr>`}
      </tbody>
    </table>

    <footer class="signoff">
      <div class="signoff-box">
        <strong>Coordinator Signature &amp; Date</strong>
        <span>${escapeHtml(options.coordinatorName || "")}</span>
      </div>
      <div class="signoff-box">
        <strong>Mobilizer Signature &amp; Date</strong>
        <span>${escapeHtml(options.mobilizerName)}</span>
      </div>
      <div class="signoff-box">
        <strong>Branch Manager / Auditor Review</strong>
        <span>Verified &amp; filed</span>
      </div>
    </footer>
  </body>
</html>`;
}

export function printFieldAuditSheet(options: FieldAuditSheetOptions): void {
  const html = buildFieldAuditSheetHtml(options);
  printHtmlDocument(html, "Could not open print dialog for field audit sheet.");
}

export function downloadFieldAuditCsv(options: FieldAuditSheetOptions): void {
  const lines: string[] = [];
  lines.push(
    csvRow([
      "Mobilizer",
      "Branch",
      "Audit Date",
      "Customer Name",
      "Phone",
      "Account Number",
      "Account Type",
      "Route",
      "Location",
      "House Number",
      "Account Status",
      "Dormant Days",
      "Daily Plan (GHS)",
      "System Balance (GHS)",
      "Withdrawable Balance (GHS)",
      "Passbook Balance (GHS)",
      "Variance (Passbook - System)",
      "Verification Status",
      "Audit Note"
    ])
  );

  for (const item of options.rows) {
    const c = item.customer;
    const sysBal = Number(c.accountBalance ?? 0) || 0;
    const pbBal = parseBalance(item.check?.passbookBalance);
    const variance = pbBal !== null ? pbBal - sysBal : null;
    lines.push(
      csvRow([
        options.mobilizerName,
        options.branchName ?? "",
        options.auditDate,
        c.fullName,
        c.phone ?? "",
        c.accountNumber ?? "",
        c.accountType ? c.accountType.replace(/_/g, " ") : "",
        item.routeName ?? "",
        c.location ?? "",
        c.houseNumber ?? "",
        c.status,
        item.dormant ? item.dormant.daysInactive : "",
        formatAccountAmount(c.dailyContributionAmount),
        formatAccountAmount(sysBal),
        c.withdrawableBalance != null ? formatAccountAmount(c.withdrawableBalance) : "",
        pbBal !== null ? formatAccountAmount(pbBal) : "",
        variance !== null ? variance.toFixed(2) : "",
        checkStatusLabel(item.check?.status) || "Pending",
        item.check?.note?.trim() ?? ""
      ])
    );
  }

  const safeName = options.mobilizerName.replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "mobilizer";
  const filename = `field-audit-${safeName}-${options.auditDate}.csv`;
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
