import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { isValidObjectId, Model } from 'mongoose';
import { ASSISTANT_FILE_TTL_MS, AssistantFile } from './assistant-file.schema';
import { checkDocument, DocumentFileError, isDocumentName } from './document-file';
import { MAX_TABLE_FILE_BYTES, readTableFile, TableFileError, TableSheet, toCsv } from './table-file';

export type AttachmentSummary = {
  id: string;
  fileName: string;
  kind: 'TABLE' | 'DOCUMENT';
  mimeType: string;
  size: number;
  sheets: { name: string; rowCount: number }[];
  notices: string[];
};

@Injectable()
export class AssistantFilesService {
  constructor(@InjectModel(AssistantFile.name) private readonly files: Model<AssistantFile>) {}

  async upload(
    userId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer } | undefined,
  ): Promise<AttachmentSummary> {
    if (!file?.buffer) throw new BadRequestException('Chưa chọn file.');
    // multer giải mã tên file theo latin1; trình duyệt gửi UTF-8.
    const fileName = Buffer.from(file.originalname, 'latin1').toString('utf8').normalize('NFC');
    if (isDocumentName(fileName)) return this.uploadDocument(userId, fileName, file.buffer);
    if (file.buffer.length > MAX_TABLE_FILE_BYTES) throw new BadRequestException('File Excel/CSV vượt quá 2 MB.');
    let parsed: { sheets: TableSheet[]; notices: string[] };
    try {
      parsed = await readTableFile(file.buffer, fileName);
    } catch (error) {
      if (error instanceof TableFileError) throw new BadRequestException(error.message);
      throw error;
    }
    const doc = await this.files.create({
      userId,
      origin: 'UPLOAD',
      fileName,
      mimeType: file.mimetype || 'application/octet-stream',
      size: file.size,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
      sheets: parsed.sheets,
      notices: parsed.notices,
      expiresAt: new Date(Date.now() + ASSISTANT_FILE_TTL_MS),
    });
    return this.summarize(doc);
  }

  private async uploadDocument(userId: string, fileName: string, buffer: Buffer): Promise<AttachmentSummary> {
    let checked: { mimeType: string; notices: string[] };
    try {
      checked = checkDocument(buffer, fileName);
    } catch (error) {
      if (error instanceof DocumentFileError) throw new BadRequestException(error.message);
      throw error;
    }
    const doc = await this.files.create({
      userId,
      origin: 'UPLOAD',
      kind: 'DOCUMENT',
      fileName,
      mimeType: checked.mimeType,
      size: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      data: buffer,
      notices: checked.notices,
      expiresAt: new Date(Date.now() + ASSISTANT_FILE_TTL_MS),
    });
    return this.summarize(doc);
  }

  summarize(doc: AssistantFile): AttachmentSummary {
    return {
      id: String(doc._id),
      fileName: doc.fileName,
      kind: doc.kind ?? 'TABLE',
      mimeType: doc.mimeType,
      size: doc.size,
      sheets: (doc.sheets ?? []).map((sheet) => ({ name: sheet.name, rowCount: sheet.rows.length })),
      notices: doc.notices ?? [],
    };
  }

  async findOwned(userId: string, fileId: string): Promise<AssistantFile> {
    if (!isValidObjectId(fileId)) throw new NotFoundException('Không tìm thấy file (có thể đã hết hạn 24 giờ).');
    const doc = await this.files.findOne({ _id: fileId, userId });
    if (!doc) throw new NotFoundException('Không tìm thấy file (có thể đã hết hạn 24 giờ).');
    return doc;
  }

  async findOwnedMany(userId: string, fileIds: string[]): Promise<AssistantFile[]> {
    const ids = fileIds.filter((id) => isValidObjectId(id));
    if (!ids.length) return [];
    return this.files.find({ _id: { $in: ids }, userId, origin: 'UPLOAD' });
  }

  /** Lấy một sheet theo tên (không phân biệt hoa thường) hoặc sheet có dữ liệu đầu tiên. */
  pickSheet(doc: AssistantFile, sheetName?: string): TableSheet {
    const sheets = doc.sheets ?? [];
    if (doc.kind === 'DOCUMENT' || !sheets.length) {
      throw new BadRequestException(`"${doc.fileName}" là ảnh/PDF, không phải bảng Excel/CSV.`);
    }
    if (sheetName) {
      const found = sheets.find((sheet) => sheet.name.toLowerCase() === sheetName.toLowerCase());
      if (!found) {
        throw new BadRequestException(`Không có sheet "${sheetName}". Các sheet: ${sheets.map((s) => s.name).join(', ')}.`);
      }
      return found;
    }
    return sheets.find((sheet) => sheet.rows.length > 1) ?? sheets[0];
  }

  async createGenerated(
    userId: string,
    conversationId: string | undefined,
    fileName: string,
    table: (string | number | null | undefined)[][],
  ): Promise<{ id: string; fileName: string }> {
    const content = toCsv(table);
    const doc = await this.files.create({
      userId,
      conversationId,
      origin: 'GENERATED',
      fileName,
      mimeType: 'text/csv; charset=utf-8',
      size: Buffer.byteLength(content, 'utf8'),
      content,
      notices: [],
      expiresAt: new Date(Date.now() + ASSISTANT_FILE_TTL_MS),
    });
    return { id: String(doc._id), fileName };
  }

  async download(userId: string, fileId: string): Promise<{ fileName: string; mimeType: string; body: Buffer }> {
    const doc = await this.findOwned(userId, fileId);
    if (doc.origin === 'GENERATED') {
      return { fileName: doc.fileName, mimeType: doc.mimeType, body: Buffer.from(doc.content ?? '', 'utf8') };
    }
    if (doc.kind === 'DOCUMENT') {
      return { fileName: doc.fileName, mimeType: doc.mimeType, body: Buffer.from(doc.data ?? Buffer.alloc(0)) };
    }
    // Excel/CSV tải lên chỉ còn bảng đã đọc: trả lại dưới dạng CSV của sheet đầu.
    const sheet = this.pickSheet(doc);
    return {
      fileName: doc.fileName.replace(/\.[^.]+$/, '') + '.csv',
      mimeType: 'text/csv; charset=utf-8',
      body: Buffer.from(toCsv(sheet.rows), 'utf8'),
    };
  }
}
