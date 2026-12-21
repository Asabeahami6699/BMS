import { fetchCustomerFormScanImage, type CustomerFormScan } from "./api";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not prepare the form for print."));
    reader.readAsDataURL(blob);
  });
}

async function jpegDataUrlFromScan(scan: CustomerFormScan): Promise<string> {
  const blob = await fetchCustomerFormScanImage(scan.id);
  const jpegBlob =
    blob.type === "image/jpeg" || blob.type === "image/jpg"
      ? blob
      : new Blob([blob], { type: "image/jpeg" });
  const dataUrl = await blobToDataUrl(jpegBlob);
  if (!dataUrl.startsWith("data:image/")) {
    throw new Error("The stored form page could not be opened for print.");
  }
  return dataUrl;
}

function waitForPrintImages(win: Window): Promise<void> {
  const images = Array.from(win.document.images);
  if (images.length === 0) {
    return Promise.reject(new Error("No form pages loaded for print."));
  }
  return Promise.all(
    images.map(
      (image) =>
        new Promise<void>((resolve, reject) => {
          if (image.complete) {
            if (image.naturalWidth > 0) {
              resolve();
            } else {
              reject(new Error("A form page failed to load for print."));
            }
            return;
          }
          image.onload = () => resolve();
          image.onerror = () => reject(new Error("A form page failed to load for print."));
        })
    )
  ).then(() => undefined);
}

export async function downloadCustomerFormScan(
  scan: CustomerFormScan,
  fileStem: string
): Promise<void> {
  const blob = await fetchCustomerFormScanImage(scan.id);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${fileStem}-page-${scan.pageNumber}.jpg`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function printCustomerFormScans(
  scans: CustomerFormScan[],
  title: string
): Promise<void> {
  if (scans.length === 0) {
    throw new Error("No form pages to print.");
  }

  const pages = await Promise.all(
    scans.map(async (scan) => ({
      scan,
      dataUrl: await jpegDataUrlFromScan(scan)
    }))
  );

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)}</title>
    <style>
      @page { margin: 8mm; }
      html, body { margin: 0; padding: 0; background: #fff; }
      h1 { font: 16px Georgia, serif; margin: 12px 16px; }
      .page { break-after: page; page-break-after: always; }
      .page:last-child { break-after: auto; page-break-after: auto; }
      img { display: block; width: 100%; height: auto; }
      @media print {
        h1 { display: none; }
        img { width: 100%; height: auto; max-height: 277mm; object-fit: contain; }
      }
    </style>
  </head>
  <body>
    <h1>${escapeHtml(title)}</h1>
    ${pages
      .map(
        (page) =>
          `<section class="page"><img src="${page.dataUrl}" alt="Form page ${page.scan.pageNumber}" /></section>`
      )
      .join("")}
  </body>
</html>`;

  const win = window.open("", "_blank");
  if (!win) {
    throw new Error("Allow pop-ups to print this form.");
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
  await waitForPrintImages(win);
  win.focus();
  win.print();
}
