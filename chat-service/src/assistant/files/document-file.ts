/**
 * Ảnh / PDF người dùng đính kèm (phiếu gửi hàng viết tay, hoá đơn, ảnh chụp
 * danh sách...). Server không tự đọc nội dung: file được gửi nguyên cho Gemini
 * (multimodal) trong lượt hỏi, nên kết quả AI đọc luôn là nháp phải đối chiếu.
 */

export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_PAGES = 20;

export class DocumentFileError extends Error {}

const startsWith = (bytes: Buffer, signature: number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

/** Loại file theo vài byte đầu — không tin đuôi tên file hay Content-Type trình duyệt gửi. */
export function sniffDocumentType(bytes: Buffer): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

export const isDocumentName = (fileName: string) => /\.(png|jpe?g|webp|pdf)$/i.test(fileName);

/** Đếm trang PDF gần đúng (đủ để chặn file quá dài trước khi gửi cho AI). */
function countPdfPages(bytes: Buffer): number {
  const text = bytes.toString('latin1');
  return (text.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}

export function checkDocument(bytes: Buffer, fileName: string): { mimeType: string; notices: string[] } {
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new DocumentFileError('Ảnh/PDF vượt quá 5 MB.');
  const mimeType = sniffDocumentType(bytes);
  if (!mimeType) {
    throw new DocumentFileError(`"${fileName}" không phải ảnh JPG/PNG/WEBP hoặc PDF hợp lệ.`);
  }
  const notices: string[] = [];
  if (mimeType === 'application/pdf') {
    const pages = countPdfPages(bytes);
    if (pages > MAX_PDF_PAGES) throw new DocumentFileError(`PDF có ${pages} trang — tối đa ${MAX_PDF_PAGES} trang mỗi file.`);
    if (pages) notices.push(`PDF ${pages} trang.`);
  }
  return { mimeType, notices };
}
