import { Injectable } from '@nestjs/common';

@Injectable()
export class ChatService {
  // In a real scenario, inject Mongoose Model here
  constructor() {}

  async saveMessage(orderId: string, senderId: string, message: string) {
    console.log(`[ChatService] Saved message for order ${orderId} from ${senderId}: ${message}`);
    // await this.messageModel.create({ orderId, senderId, message, timestamp: new Date() });
    return { orderId, senderId, message, timestamp: new Date() };
  }

  async getMessagesForOrder(orderId: string) {
    // return this.messageModel.find({ orderId }).sort({ timestamp: 1 }).exec();
    return [];
  }
}
