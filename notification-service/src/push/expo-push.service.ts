import { Injectable, Logger } from '@nestjs/common';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export type PushOptions = {
  /** "high" đánh thức thiết bị đang ngủ — dùng cho thông báo có hạn phản hồi ngắn (offer đơn). */
  priority?: 'default' | 'normal' | 'high';
  /** Giây; sau hạn này Expo bỏ push thay vì giao muộn một offer đã hết hiệu lực. */
  ttl?: number;
  /** Android notification channel. */
  channelId?: string;
};

/** Gui push qua Expo Push Service - khong can Firebase project, dung Expo push token cua client. */
@Injectable()
export class ExpoPushService {
  private readonly logger = new Logger(ExpoPushService.name);

  async send(
    expoPushToken: string,
    title: string,
    body: string,
    data?: Record<string, unknown>,
    options: PushOptions = {},
  ): Promise<boolean> {
    if (!expoPushToken.startsWith('ExponentPushToken')) {
      this.logger.warn(`Skipped push: "${expoPushToken}" is not a valid Expo push token.`);
      return false;
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (process.env.EXPO_ACCESS_TOKEN) {
        headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
      }

      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify([
          {
            to: expoPushToken,
            title,
            body,
            data: data ?? {},
            sound: 'default',
            ...(options.priority ? { priority: options.priority } : {}),
            ...(options.ttl !== undefined ? { ttl: options.ttl } : {}),
            ...(options.channelId ? { channelId: options.channelId } : {}),
          },
        ]),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        this.logger.warn(`Expo push request failed with status ${response.status}.`);
        return false;
      }

      const result = (await response.json()) as { data?: Array<{ status: string; message?: string }> };
      const ticket = result.data?.[0];
      if (ticket?.status === 'error') {
        this.logger.warn(`Expo push ticket error: ${ticket.message}`);
        return false;
      }
      return true;
    } catch (error: any) {
      this.logger.warn(`Failed to send Expo push: ${error.message}`);
      return false;
    }
  }
}
