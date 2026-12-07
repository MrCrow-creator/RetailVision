export const MAX_ANSWER_IMAGE_BYTES = 5 * 1024 * 1024;
export const ANSWER_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface PreparedAnswerImage {
  mimeType: "image/jpeg" | "image/png";
  dataBase64: string;
  /** Blob safe for an object URL preview. */
  blob: Blob;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the image file."));
    reader.readAsDataURL(blob);
  });
}

/** The backend contract accepts JPEG/PNG only; WEBP is transcoded client-side. */
async function webpToPng(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG conversion failed");
    return blob;
  } finally {
    bitmap.close();
  }
}

/** Validates type/size, transcodes WEBP to PNG, returns base64 payload. */
export async function prepareAnswerImage(file: File): Promise<PreparedAnswerImage> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error("unsupported_type");
  }
  let blob: Blob = file;
  let mimeType: "image/jpeg" | "image/png" = file.type === "image/png" ? "image/png" : "image/jpeg";
  if (file.type === "image/webp") {
    blob = await webpToPng(file);
    mimeType = "image/png";
  }
  if (blob.size > MAX_ANSWER_IMAGE_BYTES) {
    throw new Error("too_large");
  }
  const dataBase64 = await blobToBase64(blob);
  return { mimeType, dataBase64, blob };
}
