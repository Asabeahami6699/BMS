import {
  formatAccountAmount,
  type LedgerPassbookPage,
  type LedgerPassbookRow
} from "@bms/shared";
import { getCompanyProfile } from "./api";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function rowHtml(row: LedgerPassbookRow): string {
  if (row.kind === "blank") {
    return `<tr class="blank"><td></td><td></td><td></td><td></td><td class="sign"></td></tr>`;
  }
  if (row.kind === "brought_forward") {
    return `<tr class="bf"><td>B/F</td><td></td><td></td><td>${escapeHtml(formatAccountAmount(row.balance))}</td><td class="sign"></td></tr>`;
  }
  const reversed = row.entry.reversalStatus === "reversed";
  const deposit =
    row.side === "deposit" ? escapeHtml(formatAccountAmount(row.entry.amount)) : "";
  const withdrawal =
    row.side === "withdrawal" ? escapeHtml(formatAccountAmount(row.entry.amount)) : "";
  const date = escapeHtml(formatPassbookDate(row.entry.createdAt));
  return `<tr class="${reversed ? "reversed" : ""}">
    <td>${date}${reversed ? '<div class="rev">Reversed</div>' : ""}</td>
    <td class="dep">${deposit}</td>
    <td class="wd">${withdrawal}</td>
    <td>${escapeHtml(formatAccountAmount(row.entry.balanceAfter))}</td>
    <td class="sign"></td>
  </tr>`;
}

function printHtmlViaIframe(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.style.visibility = "hidden";
    document.body.appendChild(iframe);

    const cleanup = () => {
      window.setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      }, 1500);
    };

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument ?? win?.document;
    if (!win || !doc) {
      cleanup();
      reject(new Error("Could not prepare print preview."));
      return;
    }

    doc.open();
    doc.write(html);
    doc.close();

    window.setTimeout(() => {
      try {
        win.focus();
        win.onafterprint = () => cleanup();
        win.print();
        window.setTimeout(cleanup, 60_000);
        resolve();
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error("Could not open print dialog."));
      }
    }, 120);
  });
}

export async function printLedgerPassbookPage(options: {
  title: string;
  customerName: string;
  accountNumber?: string;
  controllerName?: string;
  page: LedgerPassbookPage;
  pageCount: number;
  linesPerPage: number;
  companyName?: string;
}): Promise<void> {
  let companyName = options.companyName?.trim() || "Company";
  let logoUrl: string | undefined;
  try {
    const profile = await getCompanyProfile();
    if (profile.name?.trim()) {
      companyName = profile.name.trim();
    }
    if (profile.logoUrl?.startsWith("data:image/")) {
      logoUrl = profile.logoUrl;
    }
  } catch {
    /* company branding is optional on the printed page */
  }

  const controller = options.controllerName?.trim()
    ? `<div class="meta-box"><span>Controller</span><strong>${escapeHtml(options.controllerName.trim())}</strong></div>`
    : "";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(options.title)} — ${escapeHtml(options.customerName)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Inter, system-ui, Segoe UI, Roboto, sans-serif; color: #0f172a; margin: 0; font-size: 12px; }
  .head { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 10px; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand img { width: 36px; height: 36px; object-fit: contain; }
  .brand h1 { margin: 0; font-size: 16px; }
  .brand p { margin: 2px 0 0; color: #475569; font-size: 11px; }
  .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 10px; }
  .meta-box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 6px 8px; }
  .meta-box span { display: block; font-size: 10px; text-transform: uppercase; color: #475569; }
  .meta-box strong { display: block; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 6px; text-align: right; height: 22px; }
  th:first-child, td:first-child, th:last-child, td:last-child { text-align: left; }
  th { background: #f8fafc; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
  td.dep { color: #15803d; font-weight: 700; }
  td.wd { color: #b91c1c; font-weight: 700; }
  tr.bf td { background: #eff6ff; font-weight: 700; }
  tr.reversed { color: #64748b; }
  tr.reversed td.dep, tr.reversed td.wd { color: #64748b; }
  .rev { font-size: 9px; color: #b91c1c; }
  td.sign { min-width: 72px; }
  .foot { margin-top: 8px; color: #475569; font-size: 10px; }
</style>
</head>
<body>
  <div class="head">
    <div class="brand">
      ${logoUrl ? `<img src="${logoUrl}" alt="" />` : ""}
      <div>
        <h1>${escapeHtml(companyName)}</h1>
        <p>${escapeHtml(options.title)}</p>
      </div>
    </div>
  </div>
  <div class="meta">
    <div class="meta-box"><span>Account name</span><strong>${escapeHtml(options.customerName)}</strong></div>
    <div class="meta-box"><span>Account number</span><strong>${escapeHtml(options.accountNumber || "—")}</strong></div>
    <div class="meta-box"><span>Page</span><strong>${options.page.pageNumber} of ${options.pageCount}</strong></div>
    ${controller}
  </div>
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Deposit</th>
        <th>Withdrawal</th>
        <th>Balance</th>
        <th>Sign</th>
      </tr>
    </thead>
    <tbody>
      ${options.page.rows.map((row) => rowHtml(row)).join("")}
    </tbody>
  </table>
  <p class="foot">${options.linesPerPage} lines on this page. Sign on the printed line. On screen, that column shows who posted the entry.</p>
</body>
</html>`;

  await printHtmlViaIframe(html);
}
