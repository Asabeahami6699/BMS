import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { compressImageDataUrl, isDataUrlWithinLimit } from "../lib/imageCompress";
import { useToast } from "./Toast";

export type CropPhotoKind = "id_card" | "portrait";

type AspectMode = "id_card" | "portrait" | "square" | "free";

type CropRect = {
  /** Normalized 0..1 coordinates relative to the displayed image. */
  x: number;
  y: number;
  w: number;
  h: number;
};

type DragHandle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

type Props = {
  open: boolean;
  imageSrc: string | null;
  fileName?: string;
  kind: CropPhotoKind;
  title?: string;
  allowSkip?: boolean;
  onCancel: () => void;
  onApply: (croppedDataUrl: string, fileName: string) => void;
  onUseFull?: () => void;
};

const MIN_CROP_FRAC = 0.12;
const MAX_OUTPUT_EDGE = 1280;

/** Aspect ratio (width / height) for each locked mode, or null for free-form. */
function aspectRatioForMode(mode: AspectMode): number | null {
  switch (mode) {
    case "id_card":
      return 1.586; // ISO/IEC 7810 ID-1 (Ghana Card: 85.6mm x 54mm)
    case "portrait":
      return 3 / 4; // Classic passport / KYC portrait
    case "square":
      return 1;
    case "free":
      return null;
  }
}

function defaultModeForKind(kind: CropPhotoKind): AspectMode {
  return kind === "id_card" ? "id_card" : "portrait";
}

function computeDefaultCrop(
  imgWidth: number,
  imgHeight: number,
  mode: AspectMode,
  kind: CropPhotoKind
): CropRect {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const imgAspect = safeW / safeH;
  const targetAspect = aspectRatioForMode(mode);

  if (!targetAspect) {
    return { x: 0.06, y: 0.06, w: 0.88, h: 0.88 };
  }

  // Fill ~86% of the constraining dimension (slightly tighter for portrait full-body shots).
  const fill = kind === "portrait" ? 0.82 : 0.88;
  let w: number;
  let h: number;

  // In normalized coordinates, (w * safeW) / (h * safeH) = targetAspect => w / h = targetAspect / imgAspect
  const normRatio = targetAspect / imgAspect;
  if (normRatio >= 1) {
    w = fill;
    h = w / normRatio;
    if (h > fill) {
      h = fill;
      w = h * normRatio;
    }
  } else {
    h = fill;
    w = h * normRatio;
    if (w > fill) {
      w = fill;
      h = w / normRatio;
    }
  }

  w = Math.min(1, Math.max(MIN_CROP_FRAC, w));
  h = Math.min(1, Math.max(MIN_CROP_FRAC, h));
  const x = (1 - w) / 2;
  // For full-body portrait photos, bias default box slightly upward toward head & shoulders.
  const maxY = 1 - h;
  const y = kind === "portrait" && imgAspect < 0.85 ? Math.min(maxY, maxY * 0.28) : maxY / 2;
  return { x, y, w, h };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith("data:") && !src.startsWith("blob:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image for cropping"));
    img.src = src;
  });
}

async function rotateImage90Clockwise(src: string): Promise<string> {
  const img = await loadImageElement(src);
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalHeight || img.height;
  canvas.height = img.naturalWidth || img.width;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not rotate image");
  }
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -(img.naturalWidth || img.width) / 2, -(img.naturalHeight || img.height) / 2);
  return canvas.toDataURL("image/jpeg", 0.92);
}

export function ImageCropModal({
  open,
  imageSrc,
  fileName = "cropped-photo.jpg",
  kind,
  title,
  allowSkip = false,
  onCancel,
  onApply,
  onUseFull
}: Props) {
  const { showToast } = useToast();
  const [workingSrc, setWorkingSrc] = useState<string | null>(null);
  const [mode, setMode] = useState<AspectMode>(defaultModeForKind(kind));
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<CropRect>({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
  const [busy, setBusy] = useState(false);

  const stageImgRef = useRef<HTMLImageElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    handle: DragHandle;
    startClientX: number;
    startClientY: number;
    startCrop: CropRect;
    frameWidth: number;
    frameHeight: number;
  } | null>(null);

  useEffect(() => {
    if (!open || !imageSrc) {
      setWorkingSrc(null);
      setImgSize(null);
      return;
    }
    const initialMode = defaultModeForKind(kind);
    setMode(initialMode);
    setWorkingSrc(imageSrc);
    setImgSize(null);
  }, [open, imageSrc, kind]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !busy) {
        onCancel();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  const handleImageLoaded = useCallback(() => {
    const el = stageImgRef.current;
    if (!el || !el.naturalWidth || !el.naturalHeight) return;
    const dims = { w: el.naturalWidth, h: el.naturalHeight };
    setImgSize(dims);
    setCrop(computeDefaultCrop(dims.w, dims.h, mode, kind));
  }, [mode, kind]);

  function handleSelectMode(nextMode: AspectMode) {
    setMode(nextMode);
    if (imgSize) {
      setCrop(computeDefaultCrop(imgSize.w, imgSize.h, nextMode, kind));
    }
  }

  function handleReset() {
    if (imgSize) {
      setCrop(computeDefaultCrop(imgSize.w, imgSize.h, mode, kind));
    }
  }

  async function handleRotate() {
    if (!workingSrc || busy) return;
    setBusy(true);
    try {
      const rotated = await rotateImage90Clockwise(workingSrc);
      setImgSize(null);
      setWorkingSrc(rotated);
    } catch {
      showToast("Could not rotate this image. Try re-uploading it.", "error");
    } finally {
      setBusy(false);
    }
  }

  function beginDrag(handle: DragHandle, event: React.PointerEvent<HTMLElement>) {
    if (busy) return;
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);

    dragRef.current = {
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCrop: { ...crop },
      frameWidth: rect.width,
      frameHeight: rect.height
    };
  }

  function onPointerMove(event: React.PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;

    event.preventDefault();
    const dx = (event.clientX - drag.startClientX) / drag.frameWidth;
    const dy = (event.clientY - drag.startClientY) / drag.frameHeight;
    const s = drag.startCrop;
    const lockedAspect = aspectRatioForMode(mode);
    const frameAspect = drag.frameWidth / Math.max(1, drag.frameHeight);
    // In normalized coords, w / h = lockedAspect / frameAspect
    const normRatio = lockedAspect ? lockedAspect / frameAspect : null;

    if (drag.handle === "move") {
      setCrop({
        x: clamp(s.x + dx, 0, 1 - s.w),
        y: clamp(s.y + dy, 0, 1 - s.h),
        w: s.w,
        h: s.h
      });
      return;
    }

    if (!normRatio) {
      // Free-form resize on all 4 corners + 4 edges
      let left = s.x;
      let right = s.x + s.w;
      let top = s.y;
      let bottom = s.y + s.h;

      if (drag.handle.includes("w")) {
        left = clamp(s.x + dx, 0, right - MIN_CROP_FRAC);
      }
      if (drag.handle.includes("e")) {
        right = clamp(s.x + s.w + dx, left + MIN_CROP_FRAC, 1);
      }
      if (drag.handle.includes("n")) {
        top = clamp(s.y + dy, 0, bottom - MIN_CROP_FRAC);
      }
      if (drag.handle.includes("s")) {
        bottom = clamp(s.y + s.h + dy, top + MIN_CROP_FRAC, 1);
      }

      setCrop({
        x: left,
        y: top,
        w: right - left,
        h: bottom - top
      });
      return;
    }

    // Aspect-locked resize from anchor opposite the dragged handle
    const minW = Math.max(MIN_CROP_FRAC, MIN_CROP_FRAC * normRatio);
    const minH = Math.max(MIN_CROP_FRAC, MIN_CROP_FRAC / normRatio);

    let anchorX: number;
    let anchorY: number;
    let maxW: number;
    let maxH: number;
    let proposedW: number;
    let proposedH: number;

    if (drag.handle === "se") {
      anchorX = s.x;
      anchorY = s.y;
      maxW = 1 - anchorX;
      maxH = 1 - anchorY;
      proposedW = s.w + dx;
      proposedH = s.h + dy;
    } else if (drag.handle === "sw") {
      anchorX = s.x + s.w;
      anchorY = s.y;
      maxW = anchorX;
      maxH = 1 - anchorY;
      proposedW = s.w - dx;
      proposedH = s.h + dy;
    } else if (drag.handle === "ne") {
      anchorX = s.x;
      anchorY = s.y + s.h;
      maxW = 1 - anchorX;
      maxH = anchorY;
      proposedW = s.w + dx;
      proposedH = s.h - dy;
    } else if (drag.handle === "nw") {
      anchorX = s.x + s.w;
      anchorY = s.y + s.h;
      maxW = anchorX;
      maxH = anchorY;
      proposedW = s.w - dx;
      proposedH = s.h - dy;
    } else if (drag.handle === "e") {
      anchorX = s.x;
      anchorY = s.y + s.h / 2;
      maxW = 1 - anchorX;
      maxH = Math.min(anchorY, 1 - anchorY) * 2;
      proposedW = s.w + dx;
      proposedH = proposedW / normRatio;
    } else if (drag.handle === "w") {
      anchorX = s.x + s.w;
      anchorY = s.y + s.h / 2;
      maxW = anchorX;
      maxH = Math.min(anchorY, 1 - anchorY) * 2;
      proposedW = s.w - dx;
      proposedH = proposedW / normRatio;
    } else if (drag.handle === "s") {
      anchorX = s.x + s.w / 2;
      anchorY = s.y;
      maxW = Math.min(anchorX, 1 - anchorX) * 2;
      maxH = 1 - anchorY;
      proposedH = s.h + dy;
      proposedW = proposedH * normRatio;
    } else {
      // "n"
      anchorX = s.x + s.w / 2;
      anchorY = s.y + s.h;
      maxW = Math.min(anchorX, 1 - anchorX) * 2;
      maxH = anchorY;
      proposedH = s.h - dy;
      proposedW = proposedH * normRatio;
    }

    // Drive size from whichever axis moved more proportionally
    const wFromH = proposedH * normRatio;
    let nextW = Math.abs(dx) >= Math.abs(dy) ? proposedW : wFromH;
    const capW = Math.min(maxW, maxH * normRatio);
    nextW = clamp(nextW, Math.min(minW, capW), capW);
    let nextH = nextW / normRatio;
    if (nextH < minH && capW >= minH * normRatio) {
      nextH = minH;
      nextW = nextH * normRatio;
    }

    let nextX: number;
    let nextY: number;
    if (drag.handle === "se") {
      nextX = anchorX;
      nextY = anchorY;
    } else if (drag.handle === "sw") {
      nextX = anchorX - nextW;
      nextY = anchorY;
    } else if (drag.handle === "ne") {
      nextX = anchorX;
      nextY = anchorY - nextH;
    } else if (drag.handle === "nw") {
      nextX = anchorX - nextW;
      nextY = anchorY - nextH;
    } else if (drag.handle === "e") {
      nextX = anchorX;
      nextY = anchorY - nextH / 2;
    } else if (drag.handle === "w") {
      nextX = anchorX - nextW;
      nextY = anchorY - nextH / 2;
    } else if (drag.handle === "s") {
      nextX = anchorX - nextW / 2;
      nextY = anchorY;
    } else {
      nextX = anchorX - nextW / 2;
      nextY = anchorY - nextH;
    }

    setCrop({
      x: clamp(nextX, 0, 1 - nextW),
      y: clamp(nextY, 0, 1 - nextH),
      w: nextW,
      h: nextH
    });
  }

  function endDrag() {
    dragRef.current = null;
  }

  async function handleApplyCrop() {
    if (!workingSrc || busy) return;
    setBusy(true);
    try {
      const img = await loadImageElement(workingSrc);
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;

      const sx = Math.max(0, Math.round(crop.x * natW));
      const sy = Math.max(0, Math.round(crop.y * natH));
      const sw = Math.max(1, Math.min(natW - sx, Math.round(crop.w * natW)));
      const sh = Math.max(1, Math.min(natH - sy, Math.round(crop.h * natH)));

      const scale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(sw, sh));
      const outW = Math.max(1, Math.round(sw * scale));
      const outH = Math.max(1, Math.round(sh * scale));

      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas context unavailable");
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);

      const rawJpeg = canvas.toDataURL("image/jpeg", 0.92);
      const compressed = await compressImageDataUrl(rawJpeg);
      if (!isDataUrlWithinLimit(compressed)) {
        showToast("Cropped photo is still too large. Try a tighter crop.", "error");
        return;
      }
      onApply(compressed, fileName);
    } catch {
      showToast(
        "Could not crop this photo (try uploading a fresh image from your device).",
        "error"
      );
    } finally {
      setBusy(false);
    }
  }

  if (!open || !workingSrc) {
    return null;
  }

  const isIdCard = kind === "id_card";
  const modalTitle = title ?? (isIdCard ? "Crop ID card photo" : "Crop customer face photo");
  const modalSubtitle = isIdCard
    ? "Drag the corners to frame only the ID card cleanly (use Rotate if sideways)."
    : "Drag the box or corners to frame the customer's face and shoulders cleanly.";

  const modeOptions: Array<{ id: AspectMode; label: string }> = isIdCard
    ? [
        { id: "id_card", label: "ID Card" },
        { id: "free", label: "Free" }
      ]
    : [
        { id: "portrait", label: "Portrait (3:4)" },
        { id: "square", label: "Square (1:1)" },
        { id: "free", label: "Free" }
      ];

  return createPortal(
    <div
      className="modal-backdrop modal-backdrop--stacked image-crop-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="modal-panel image-crop-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="image-crop-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-header">
          <div>
            <h2 id="image-crop-modal-title">{modalTitle}</h2>
            <p className="muted modal-subtitle">{modalSubtitle}</p>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={() => {
              if (!busy) onCancel();
            }}
            aria-label="Close"
          >
            ✕
          </button>
        </header>

        <div className="modal-body image-crop-body">
          <div className="image-crop-toolbar">
            <div className="image-crop-modes" role="group" aria-label="Crop aspect ratio">
              {modeOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`image-crop-mode-btn${mode === opt.id ? " is-active" : ""}`}
                  disabled={busy}
                  onClick={() => handleSelectMode(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="image-crop-tools">
              <button
                type="button"
                className="button secondary image-crop-tool-btn"
                disabled={busy}
                onClick={() => void handleRotate()}
                title="Rotate 90 degrees clockwise"
              >
                ↻ Rotate 90°
              </button>
              <button
                type="button"
                className="button secondary image-crop-tool-btn"
                disabled={busy}
                onClick={handleReset}
                title="Reset crop frame"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="image-crop-stage">
            <div ref={frameRef} className="image-crop-frame">
              <img
                ref={stageImgRef}
                src={workingSrc}
                alt="Photo to crop"
                className="image-crop-source"
                crossOrigin={
                  !workingSrc.startsWith("data:") && !workingSrc.startsWith("blob:")
                    ? "anonymous"
                    : undefined
                }
                draggable={false}
                onLoad={handleImageLoaded}
              />

              {imgSize ? (
                <div
                  className={`image-crop-selection image-crop-selection--${kind}`}
                  style={{
                    left: `${crop.x * 100}%`,
                    top: `${crop.y * 100}%`,
                    width: `${crop.w * 100}%`,
                    height: `${crop.h * 100}%`
                  }}
                  onPointerDown={(e) => beginDrag("move", e)}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  {/* Subtle rule-of-thirds grid */}
                  <span className="image-crop-grid image-crop-grid--h1" aria-hidden />
                  <span className="image-crop-grid image-crop-grid--h2" aria-hidden />
                  <span className="image-crop-grid image-crop-grid--v1" aria-hidden />
                  <span className="image-crop-grid image-crop-grid--v2" aria-hidden />

                  {kind === "portrait" ? (
                    <span className="image-crop-face-guide" aria-hidden />
                  ) : null}

                  {/* 4 corner handles */}
                  {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                    <span
                      key={corner}
                      className={`image-crop-handle image-crop-handle--${corner}`}
                      onPointerDown={(e) => beginDrag(corner, e)}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  ))}

                  {/* 4 edge handles */}
                  {(["n", "s", "e", "w"] as const).map((edge) => (
                    <span
                      key={edge}
                      className={`image-crop-edge image-crop-edge--${edge}`}
                      onPointerDown={(e) => beginDrag(edge, e)}
                      onPointerMove={onPointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  ))}
                </div>
              ) : (
                <p className="image-crop-loading">Loading photo…</p>
              )}
            </div>
          </div>
        </div>

        <footer className="modal-footer image-crop-footer">
          <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          {allowSkip && onUseFull ? (
            <button type="button" className="button secondary" disabled={busy} onClick={onUseFull}>
              Use full photo
            </button>
          ) : null}
          <button
            type="button"
            className="button"
            disabled={busy || !imgSize}
            onClick={() => void handleApplyCrop()}
          >
            {busy ? "Cropping…" : "Apply crop"}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
