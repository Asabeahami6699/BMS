import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { compressFormScanJpeg, MAX_FORM_SCAN_BYTES } from "./customerFormScanService.js";

describe("compressFormScanJpeg", () => {
  it("stores a readable JPEG under the lightweight size cap", async () => {
    const source = await sharp({
      create: {
        width: 2400,
        height: 3200,
        channels: 3,
        background: { r: 245, g: 245, b: 240 }
      }
    })
      .jpeg({ quality: 95 })
      .toBuffer();

    const compressed = await compressFormScanJpeg(source);
    expect(compressed.jpeg.length).toBeLessThanOrEqual(MAX_FORM_SCAN_BYTES);
    expect(compressed.width).toBeLessThanOrEqual(1600);
    expect(compressed.height).toBeLessThanOrEqual(1600);
    expect(compressed.jpeg.subarray(0, 2).toString("hex")).toBe("ffd8");
  });
});
