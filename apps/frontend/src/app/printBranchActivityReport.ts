import {
  COMPANY_LOGO_WATERMARK_STYLES,
  companyLogoWatermarkHtml,
  isUsableLogoUrl,
  resolveCompanyFormBrand
} from "./companyFormBrand";

type MoneyRow = {
  label: string;
  value: string;
};

type BranchRow = {
  name: string;
  transactions: number;
  accountsCreated: number;
  deposits: string;
  susu: string;
  withdrawals: string;
  total: string;
};

type AgentRow = {
  name: string;
  collections: string;
  susu: number;
  deposits: number;
  withdrawals: number;
};

export type BranchActivityPrintInput = {
  tenantName?: string;
  periodLabel: string;
  fromDate: string;
  toDate: string;
  branchLabel: string;
  summary: MoneyRow[];
  branches: BranchRow[];
  agents: AgentRow[];
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function waitForPrintImages(win: Window): Promise<void> {
  const images = Array.from(win.document.images);
  if (images.length === 0) {
    return Promise.resolve();
  }
  return Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve) => {
          if (image.complete) {
            resolve();
            return;
          }
          image.onload = () => resolve();
          image.onerror = () => resolve();
        })
    )
  ).then(() => undefined);
}

export async function printBranchActivityReport(input: BranchActivityPrintInput): Promise<void> {
  const brand = await resolveCompanyFormBrand({
    companyName: input.tenantName
  });
  const logoUrl = isUsableLogoUrl(brand.companyLogoUrl) ? brand.companyLogoUrl : undefined;
  const company = brand.companyName?.trim() || input.tenantName?.trim() || "Company";
  const logoHtml = logoUrl
    ? `<img class="report-brand__logo" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(company)} logo" />`
    : "";

  const summaryRows = input.summary
    .map(
      (row) =>
        `<tr><th>${escapeHtml(row.label)}</th><td>${escapeHtml(row.value)}</td></tr>`
    )
    .join("");
  const branchRows = input.branches
    .map(
      (row) =>
        `<tr><td>${escapeHtml(row.name)}</td><td>${row.transactions}</td><td>${row.accountsCreated}</td><td>${escapeHtml(row.deposits)}</td><td>${escapeHtml(row.susu)}</td><td>${escapeHtml(row.withdrawals)}</td><td>${escapeHtml(row.total)}</td></tr>`
    )
    .join("");
  const agentRows = input.agents
    .map(
      (row) =>
        `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.collections)}</td><td>${row.susu}</td><td>${row.deposits}</td><td>${row.withdrawals}</td></tr>`
    )
    .join("");

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(input.periodLabel)} branch activity</title>
    <style>
      html, body {
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      body { font-family: Georgia, serif; color: #1b1b1b; margin: 24px; }
      .report-sheet {
        position: relative;
        overflow: hidden;
        min-height: 240mm;
      }
      .report-sheet > *:not(.form-logo-watermark) {
        position: relative;
        z-index: 1;
      }
      ${COMPANY_LOGO_WATERMARK_STYLES}
      .report-brand {
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 0 0 12px;
        padding-bottom: 10px;
        border-bottom: 2px solid #1b1b1b;
      }
      .report-brand__logo {
        width: 56px;
        height: 56px;
        object-fit: contain;
      }
      .report-brand__name {
        margin: 0;
        font-size: 18px;
        font-weight: 700;
      }
      h1 { font-size: 22px; margin: 0 0 4px; }
      p { margin: 0 0 16px; color: #444; }
      table { width: 100%; border-collapse: collapse; margin: 0 0 20px; }
      th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; font-size: 13px; }
      th { background: #f4f1ea; }
      h2 { font-size: 16px; margin: 18px 0 8px; }
      @media print { body { margin: 12px; } }
    </style>
  </head>
  <body>
    <article class="report-sheet">
      ${companyLogoWatermarkHtml(logoUrl)}
      <header class="report-brand">
        ${logoHtml}
        <p class="report-brand__name">${escapeHtml(company)}</p>
      </header>
      <h1>${escapeHtml(input.periodLabel)} branch activity</h1>
      <p>${escapeHtml(company)} · ${escapeHtml(input.branchLabel)} · ${escapeHtml(input.fromDate)} to ${escapeHtml(input.toDate)}</p>
      <h2>Summary</h2>
      <table>${summaryRows}</table>
      <h2>Branch performance</h2>
      <table>
        <thead><tr><th>Branch</th><th>Transactions</th><th>Accounts created</th><th>Deposits</th><th>Daily Susu</th><th>Withdrawals</th><th>Total</th></tr></thead>
        <tbody>${branchRows || `<tr><td colspan="7">No branch activity in this period.</td></tr>`}</tbody>
      </table>
      <h2>Agent collections</h2>
      <table>
        <thead><tr><th>Agent</th><th>Collections</th><th>Susu</th><th>Deposits</th><th>Withdrawals</th></tr></thead>
        <tbody>${agentRows || `<tr><td colspan="5">No agent activity in this period.</td></tr>`}</tbody>
      </table>
    </article>
  </body>
</html>`;

  const win = window.open("", "_blank");
  if (!win) {
    throw new Error("Allow pop-ups to print this report.");
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  await waitForPrintImages(win);
  win.focus();
  win.print();
}
