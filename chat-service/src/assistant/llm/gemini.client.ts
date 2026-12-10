import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

/** Một phần nội dung theo định dạng REST của Gemini (generateContent). */
export type GeminiPart = {
  text?: string;
  /** `id` có ở Gemini 3; gửi lại cùng `id` trong functionResponse để model ghép đúng cặp. */
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  /** Gemini 3 trả kèm chữ ký suy luận; phải gửi lại nguyên vẹn ở lượt kế tiếp. */
  thoughtSignature?: string;
  /** Ảnh / PDF gửi kèm (base64) — model đọc trực tiếp. */
  inlineData?: { mimeType: string; data: string };
};

export type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] };

export type GeminiFunctionDeclaration = {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
};

export type GeminiRequest = {
  systemInstruction: string;
  contents: GeminiContent[];
  functionDeclarations: GeminiFunctionDeclaration[];
};

/**
 * Gọi Google AI Studio (Gemini) qua REST, cùng API key/model với phần quét
 * giấy tờ của iam-service. Khi chưa có GEMINI_API_KEY thì `isConfigured()`
 * trả false để service trả lời thông báo cấu hình thay vì ném lỗi.
 */
@Injectable()
export class GeminiClient {
  private readonly logger = new Logger(GeminiClient.name);
  private readonly apiKey = process.env.GEMINI_API_KEY ?? '';
  private readonly model =
    process.env.ASSISTANT_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  isConfigured(): boolean {
    return !!this.apiKey;
  }

  /** Trả về `content` của candidate đầu tiên (giữ nguyên để nối vào lịch sử khi model gọi tool). */
  async generate(request: GeminiRequest): Promise<GeminiContent> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model,
    )}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: request.systemInstruction }] },
      contents: request.contents,
      tools: request.functionDeclarations.length
        ? [{ functionDeclarations: request.functionDeclarations }]
        : undefined,
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
    };

    let response: Response;
    // Model bản free hay trả 503 "high demand" chốc lát: thử lại tối đa 2 lần.
    for (let attempt = 0; ; attempt++) {
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error: any) {
        this.logger.warn(`Gemini request failed: ${error.message}`);
        throw new ServiceUnavailableException('Trợ lý AI đang không phản hồi, vui lòng thử lại sau.');
      }
      if (attempt >= 2 || (response.status !== 500 && response.status !== 503)) break;
      this.logger.warn(`Gemini returned ${response.status}, retrying (${attempt + 1}/2)`);
      await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
    }

    const payload = (await response.json().catch(() => null)) as {
      candidates?: Array<{ content?: GeminiContent; finishReason?: string }>;
      error?: { message?: string };
    } | null;

    if (!response.ok) {
      this.logger.warn(`Gemini returned ${response.status}: ${payload?.error?.message ?? 'unknown error'}`);
      const message =
        response.status === 429
          ? 'Trợ lý AI đã hết hạn mức tạm thời, vui lòng thử lại sau ít phút.'
          : 'Trợ lý AI đang không phản hồi, vui lòng thử lại sau.';
      throw new ServiceUnavailableException(message);
    }

    const content = payload?.candidates?.[0]?.content;
    if (!content?.parts?.length) {
      // Bị chặn bởi bộ lọc an toàn hoặc trả rỗng: coi như một câu trả lời trống.
      return { role: 'model', parts: [{ text: '' }] };
    }
    return { role: 'model', parts: content.parts };
  }
}
