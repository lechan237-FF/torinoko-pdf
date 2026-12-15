// Local test shim: the real tesseract.js package is used in the app build.
export interface ShimWorker {
  recognize(image: unknown): Promise<{ data: unknown }>;
  terminate(): Promise<void>;
}
export async function createWorker(_langs?: unknown, _oem?: unknown, _opts?: unknown): Promise<ShimWorker> {
  throw new Error('OCR engine is not available in this local test build');
}
