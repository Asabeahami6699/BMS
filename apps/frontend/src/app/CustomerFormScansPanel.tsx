import { useEffect, useMemo, useRef, useState } from "react";
import type { Customer, CustomerFormScan } from "./api";
import {
  deleteCustomerFormScan,
  fetchCustomerFormScanImage,
  saveCustomerFormScan
} from "./api";
import { CameraCaptureModal } from "../components/CameraCaptureModal";
import { useToast } from "../components/Toast";
import { compressFormScanDataUrl } from "../lib/imageCompress";
import { toUserFacingError } from "../lib/networkError";
import { downloadCustomerFormScan, printCustomerFormScans } from "./customerFormScanPrint";
import { useCustomerFormScansStore } from "./stores/customerFormScansStore";

type Props = {
  customer: Customer;
  compact?: boolean;
};

function fileStem(customer: Customer): string {
  const account = customer.accountNumber?.trim() || customer.id.slice(0, 8);
  return `${customer.fullName.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "")}-${account}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function CustomerFormScansPanel({ customer, compact = false }: Props) {
  const { showToast } = useToast();
  const scans = useCustomerFormScansStore((s) => s.scans);
  const upsertScan = useCustomerFormScansStore((s) => s.upsertScan);
  const removeScan = useCustomerFormScansStore((s) => s.removeScan);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});

  const customerScans = useMemo(
    () =>
      scans
        .filter((row) => row.customerId === customer.id)
        .sort((a, b) => a.pageNumber - b.pageNumber || a.createdAt.localeCompare(b.createdAt)),
    [scans, customer.id]
  );

  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    void Promise.all(
      customerScans.map(async (scan) => {
        const blob = await fetchCustomerFormScanImage(scan.id);
        const url = URL.createObjectURL(blob);
        urls.push(url);
        return [scan.id, url] as const;
      })
    )
      .then((entries) => {
        if (cancelled) {
          for (const url of urls) {
            URL.revokeObjectURL(url);
          }
          return;
        }
        setPreviewUrls(Object.fromEntries(entries));
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewUrls({});
        }
      });
    return () => {
      cancelled = true;
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [customerScans]);

  async function storeImage(dataUrl: string) {
    setBusy(true);
    try {
      const compressed = await compressFormScanDataUrl(dataUrl);
      const scan = await saveCustomerFormScan({
        customerId: customer.id,
        imageDataUrl: compressed
      });
      upsertScan(scan);
      showToast(`Stored form page ${scan.pageNumber} (${formatBytes(scan.byteSize)})`, "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Could not store the form scan"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) {
      return;
    }
    const reader = new FileReader();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Could not read that file"));
      reader.readAsDataURL(file);
    });
    await storeImage(dataUrl);
  }

  async function handleDownload(scan: CustomerFormScan) {
    try {
      await downloadCustomerFormScan(scan, fileStem(customer));
    } catch (error) {
      showToast(toUserFacingError(error, "Could not download the form"), "error");
    }
  }

  async function handlePrint(pages: CustomerFormScan[]) {
    try {
      await printCustomerFormScans(pages, `${customer.fullName} filled form`);
    } catch (error) {
      showToast(toUserFacingError(error, "Could not print the form"), "error");
    }
  }

  async function handleDelete(scan: CustomerFormScan) {
    setBusy(true);
    try {
      await deleteCustomerFormScan(scan.id);
      removeScan(scan.id);
      showToast("Form page removed", "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Could not remove the form page"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`form-scan-panel${compact ? " form-scan-panel--compact" : ""}`}>
      <div className="form-scan-panel__head">
        <div>
          <h3>Filled form</h3>
          <p className="muted">
            Scan or photograph the customer’s filled form. Pages are stored as small JPEGs and can be
            downloaded or printed later.
          </p>
        </div>
        <div className="form-scan-panel__actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setCameraOpen(true)}
          >
            Scan / take photo
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            Upload image
          </button>
          {customerScans.length > 0 ? (
            <>
              <button
                type="button"
                className="button secondary"
                onClick={() => void handlePrint(customerScans)}
              >
                Print form
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  void (async () => {
                    for (const scan of customerScans) {
                      await handleDownload(scan);
                    }
                  })();
                }}
              >
                Download form
              </button>
            </>
          ) : null}
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          void handleFile(file);
        }}
      />

      {customerScans.length === 0 ? (
        <p className="muted">No filled form is stored for this customer yet.</p>
      ) : (
        <ul className="form-scan-grid">
          {customerScans.map((scan) => (
            <li key={scan.id} className="form-scan-card">
              {previewUrls[scan.id] ? (
                <img src={previewUrls[scan.id]} alt={`Form page ${scan.pageNumber}`} />
              ) : (
                <div className="form-scan-card__placeholder">Loading page {scan.pageNumber}…</div>
              )}
              <div className="form-scan-card__meta">
                <strong>Page {scan.pageNumber}</strong>
                <span className="muted">{formatBytes(scan.byteSize)}</span>
              </div>
              <div className="form-scan-card__actions">
                <button type="button" className="button secondary" onClick={() => void handleDownload(scan)}>
                  Download
                </button>
                <button type="button" className="button secondary" onClick={() => void handlePrint([scan])}>
                  Print
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => void handleDelete(scan)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <CameraCaptureModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(dataUrl) => {
          setCameraOpen(false);
          void storeImage(dataUrl);
        }}
        guide="Fit the filled form in the frame"
        initialFacingMode="environment"
        onFallbackNativeCamera={() => fileInputRef.current?.click()}
      />
    </section>
  );
}
