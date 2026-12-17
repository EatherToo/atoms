// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  IMAGE_ACCEPT,
  MAX_CHAT_IMAGES,
  appendImageBatch,
  imageDataUrlBytes,
  imageFilesFromClipboard,
  isSupportedImageType,
  readImageFile,
  validateImageFile,
} from "./image-input";

function pngFile(bytes = [137, 80, 78, 71, 13, 10, 26, 10], name = "shot.png"): File {
  return new File([new Uint8Array(bytes)], name, { type: "image/png" });
}

describe("image input helpers", () => {
  it("accepts exactly the supported image MIME types", () => {
    expect(IMAGE_ACCEPT).toContain("image/png");
    for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"]) {
      expect(isSupportedImageType(type)).toBe(true);
    }
    expect(isSupportedImageType("image/svg+xml")).toBe(false);
    expect(isSupportedImageType("text/plain")).toBe(false);
    expect(validateImageFile(pngFile())).toBeNull();
    const svg = new File(["<svg/>"], "x.svg", { type: "image/svg+xml" });
    expect(validateImageFile(svg)).toContain("仅支持");
  });

  it("reads a file into a data URL with a generated id and mime", async () => {
    const image = await readImageFile(pngFile([1, 2, 3, 4]));
    expect(image.id).toBeTruthy();
    expect(image.mime).toBe("image/png");
    expect(image.dataUrl).toBe("data:image/png;base64,AQIDBA==");
    expect(imageDataUrlBytes(image.dataUrl)).toBe(4);
  });

  it("rejects oversized images", async () => {
    const file = pngFile();
    Object.defineProperty(file, "size", { value: 4 * 1024 * 1024 + 1 });
    await expect(readImageFile(file)).rejects.toMatchObject({ code: "IMAGE_INVALID" });
  });

  it("extracts pasted image files from clipboard data", () => {
    const file = pngFile();
    const clipboard = {
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: "image/png", getAsFile: () => file },
      ],
      files: [file],
    } as unknown as DataTransfer;
    expect(imageFilesFromClipboard(clipboard)).toEqual([file]);
    expect(imageFilesFromClipboard(null)).toEqual([]);
  });

  it("caps count and total bytes when appending pending images", async () => {
    const images = [];
    for (let index = 0; index < MAX_CHAT_IMAGES + 1; index += 1) {
      images.push(await readImageFile(pngFile([index, 1, 2, 3], `x${index}.png`)));
    }
    const first = appendImageBatch([], images.slice(0, MAX_CHAT_IMAGES));
    expect(first.images).toHaveLength(MAX_CHAT_IMAGES);
    expect(first.error).toBeUndefined();
    const overflow = appendImageBatch(first.images, [images[MAX_CHAT_IMAGES]!]);
    expect(overflow.error).toContain("最多添加");
    expect(overflow.images).toHaveLength(MAX_CHAT_IMAGES);
  });
});
