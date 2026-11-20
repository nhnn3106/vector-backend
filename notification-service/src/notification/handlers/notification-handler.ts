/**
 * Một handler xử lý một hoặc vài routing key của exchange vector.events.
 * Consumer chỉ tra bảng routingKey → handler, không biết nghiệp vụ từng sự kiện.
 */
export interface NotificationHandler {
  readonly routingKeys: readonly string[];
  handle(payload: any): Promise<void>;
}

export const NOTIFICATION_HANDLERS = Symbol('NOTIFICATION_HANDLERS');
