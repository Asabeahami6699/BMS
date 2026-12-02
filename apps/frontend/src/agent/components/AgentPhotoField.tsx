import { useRef, useState } from "react";
import { CameraCaptureModal } from "../../components/CameraCaptureModal";
import { ImageCropModal } from "../../components/ImageCropModal";
import { useToast } from "../../components/Toast";
import { compressImageDataUrl, isDataUrlWithinLimit } from "../../lib/imageCompress";

const MAX_UPLOAD_FILE_BYTES = 12 * 1024 * 1024;

export type AgentPhotoKind = "id_card" | "portrait";

type Props = {
  label: string;
  hint: string;
  kind?: AgentPhotoKind;
  stepLabel?: string;
  photoUrl?: string;
  photoName?: string;
  onPhotoChange: (url: string | undefined, name?: string) => void;
  required?: boolean;
  captureGuide?: string;
  facingMode?: "user" | "environment";
};

function inferPhotoKind(label: string, explicit?: AgentPhotoKind): AgentPhotoKind {
  if (explicit) {
    return explicit;
  }
  return /\bid\b|card|document|ghana card/i.test(label) ? "id_card" : "portrait";
}

export function AgentPhotoField({
  label,
  hint,
  kind,
  stepLabel,
  photoUrl,
  photoName,
  onPhotoChange,
  required,
  captureGuide,
  facingMode
}: Props) {
  const { showToast } = useToast();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cropDraft, setCropDraft] = useState<{
    src: string;
    name: string;
    fromExisting: boolean;
  } | null>(null);
  const originalSourceRef = useRef<{ src: string; name: string; committedUrl?: string } | null>(
    null
  );
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement>(null);

  const resolvedKind = inferPhotoKind(label, kind);
  const isIdCard = resolvedKind === "id_card";
  const resolvedFacing = facingMode ?? (isIdCard ? "environment" : "user");

  const badgeText = stepLabel ?? (isIdCard ? "ID Document" : "Customer Face");
  const takeLabel = isIdCard ? "Capture ID card" : "Take face photo";
  const uploadLabel = isIdCard ? "Upload ID card" : "Upload face photo";
  const placeholderHeadline = isIdCard
    ? "Front of Ghana Card / ID goes here"
    : "Customer's clear face photo goes here";
  const placeholderSub = isIdCard
    ? "Do not upload a selfie here — photo must show the ID card clearly."
    : "Do not upload the ID card here — capture the customer's face.";

  function handleTakePhotoClick() {
    if (!navigator.mediaDevices?.getUserMedia) {
      nativeCameraInputRef.current?.click();
      return;
    }
    setCameraOpen(true);
  }

  function readPhotoFile(file: File) {
    if (!file.type.startsWith("image/")) {
      showToast("Please choose an image file.", "error");
      return;
    }
    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      showToast("Image must be 12 MB or smaller.", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        return;
      }
      originalSourceRef.current = { src: reader.result, name: file.name };
      setCropDraft({ src: reader.result, name: file.name, fromExisting: false });
    };
    reader.readAsDataURL(file);
  }

  async function commitFullUnedited(src: string, name: string) {
    try {
      const compressed = await compressImageDataUrl(src);
      if (!isDataUrlWithinLimit(compressed)) {
        showToast("Could not compress image enough. Try cropping or another photo.", "error");
        return;
      }
      if (originalSourceRef.current) {
        originalSourceRef.current.committedUrl = compressed;
      }
      onPhotoChange(compressed, name);
      setCropDraft(null);
    } catch {
      showToast("Could not process image.", "error");
    }
  }

  function openReCrop() {
    if (!photoUrl) return;
    const saved = originalSourceRef.current;
    const matchesCurrent = saved && saved.committedUrl === photoUrl;
    const baseSrc = matchesCurrent ? saved.src : photoUrl;
    const baseName = matchesCurrent ? saved.name : photoName ?? "cropped-photo.jpg";
    setCropDraft({ src: baseSrc, name: baseName, fromExisting: true });
  }

  return (
    <div
      className={`field agent-photo-field agent-photo-card agent-photo-card--${resolvedKind}${
        photoUrl ? " is-attached" : ""
      }`}
    >
      <div className="agent-photo-card__header">
        <span className={`agent-photo-card__badge agent-photo-card__badge--${resolvedKind}`}>
          {isIdCard ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="2.5" />
              <circle cx="8.5" cy="11" r="2" />
              <path d="M5.5 16c.8-1.5 2-2.2 3-2.2s2.2.7 3 2.2" />
              <line x1="14" y1="9.5" x2="19" y2="9.5" />
              <line x1="14" y1="13" x2="18" y2="13" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="8.5" r="4" />
              <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
            </svg>
          )}
          <span>{badgeText}</span>
        </span>

        <span
          className={`agent-photo-card__status${
            photoUrl
              ? " agent-photo-card__status--done"
              : required
                ? " agent-photo-card__status--required"
                : ""
          }`}
        >
          {photoUrl ? "✓ Attached" : required ? "Required" : "Optional"}
        </span>
      </div>

      <div className="agent-photo-card__title-block">
        <span className="agent-photo-card__title">
          {label}
          {required ? (
            <span className="field-required-star" aria-hidden="true">
              *
            </span>
          ) : null}
        </span>
        <p className="muted agent-photo-hint">{hint}</p>
      </div>

      {photoUrl ? (
        <div className={`agent-photo-preview agent-photo-preview--${resolvedKind}`}>
          <div className="agent-photo-preview__stage">
            <img src={photoUrl} alt={`${label} preview`} />
            <span className={`agent-photo-preview__tag agent-photo-card__badge--${resolvedKind}`}>
              {isIdCard ? "ID Card" : "Customer Face"}
            </span>
          </div>
          <div className="agent-photo-preview-meta">
            <span className="muted agent-photo-preview__name" title={photoName ?? "Photo attached"}>
              {photoName ?? "Photo attached"}
            </span>
            <div className="agent-photo-preview-meta__actions">
              <button type="button" className="button-link" onClick={openReCrop}>
                Crop
              </button>
              <button
                type="button"
                className="button-link button-link--danger"
                onClick={() => {
                  originalSourceRef.current = null;
                  onPhotoChange(undefined);
                }}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          className={`agent-photo-placeholder agent-photo-placeholder--${resolvedKind}`}
          role="button"
          tabIndex={0}
          onClick={() => uploadInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              uploadInputRef.current?.click();
            }
          }}
        >
          <div className="agent-photo-placeholder__art" aria-hidden="true">
            {isIdCard ? (
              <svg viewBox="0 0 80 52" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="3" width="74" height="46" rx="7" />
                <rect x="11" y="13" width="18" height="22" rx="3" />
                <circle cx="20" cy="21" r="3.5" />
                <path d="M14.5 31.5c1.2-2.6 3.1-3.8 5.5-3.8s4.3 1.2 5.5 3.8" />
                <line x1="36" y1="16" x2="66" y2="16" />
                <line x1="36" y1="24" x2="61" y2="24" />
                <line x1="36" y1="32" x2="54" y2="32" />
              </svg>
            ) : (
              <svg viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="1.8">
                <circle cx="32" cy="32" r="28" strokeDasharray="4 3" />
                <circle cx="32" cy="24" r="9.5" />
                <path d="M15 51c3-8.2 9.4-12.5 17-12.5S46 42.8 49 51" />
              </svg>
            )}
          </div>
          <div className="agent-photo-placeholder__copy">
            <strong className="agent-photo-placeholder__title">{placeholderHeadline}</strong>
            <span className="agent-photo-placeholder__sub">{placeholderSub}</span>
          </div>
        </div>
      )}

      <div className="agent-photo-actions">
        <button
          type="button"
          className="button secondary agent-photo-btn"
          onClick={handleTakePhotoClick}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
          <span>{photoUrl ? "Retake" : takeLabel}</span>
        </button>
        <button
          type="button"
          className="button secondary agent-photo-btn"
          onClick={() => uploadInputRef.current?.click()}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          <span>{photoUrl ? "Replace file" : uploadLabel}</span>
        </button>
      </div>

      <CameraCaptureModal
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(dataUrl, name) => {
          originalSourceRef.current = { src: dataUrl, name };
          setCropDraft({ src: dataUrl, name, fromExisting: false });
        }}
        guide={captureGuide}
        initialFacingMode={resolvedFacing}
        onFallbackNativeCamera={() => nativeCameraInputRef.current?.click()}
      />
      <ImageCropModal
        open={cropDraft !== null}
        imageSrc={cropDraft?.src ?? null}
        fileName={cropDraft?.name}
        kind={resolvedKind}
        allowSkip={cropDraft !== null && !cropDraft.fromExisting}
        onCancel={() => setCropDraft(null)}
        onApply={(croppedDataUrl, name) => {
          if (originalSourceRef.current) {
            originalSourceRef.current.committedUrl = croppedDataUrl;
          }
          onPhotoChange(croppedDataUrl, name);
          setCropDraft(null);
        }}
        onUseFull={
          cropDraft
            ? () => {
                void commitFullUnedited(cropDraft.src, cropDraft.name);
              }
            : undefined
        }
      />
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture={resolvedFacing}
        className="agent-photo-input"
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) {
            readPhotoFile(file);
          }
        }}
      />
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        className="agent-photo-input"
        hidden
        aria-hidden
        tabIndex={-1}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) {
            readPhotoFile(file);
          }
        }}
      />
    </div>
  );
}
