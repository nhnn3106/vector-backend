import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Server, Socket } from 'socket.io';
import { ChatService } from './chat.service';
import { OrderParticipantsService } from './order-participants.service';
import { CallLogStatus } from './schemas/chat-message.schema';

/** Phía gọi/nhận trong cuộc gọi — client dùng để hiện "Tài xế" / "Doanh nghiệp". */
export type CallParty = 'BUSINESS' | 'DRIVER';

export type CallEndReason =
  | 'HANGUP'
  | 'CANCELED'
  | 'REJECTED'
  | 'NO_ANSWER'
  | 'DISCONNECTED'
  | 'ANSWERED_ELSEWHERE';

export type CallErrorCode = 'FORBIDDEN' | 'NO_DRIVER' | 'IN_CALL' | 'OFFLINE' | 'BUSY' | 'NOT_FOUND' | 'UNAVAILABLE';

export type CallSocket = Socket & { data: { userId: string; roles: string[] } };

type IceServer = { urls: string | string[]; username?: string; credential?: string };

type ActiveCall = {
  callId: string;
  orderId: string;
  orderCode?: string;
  callerUserId: string;
  /** Role thô trong JWT của người gọi, ghi vào senderRole của dòng nhật ký. */
  callerRole: string;
  callerParty: CallParty;
  callerName?: string;
  callerSocketId: string;
  /** Mọi người được đổ chuông (đơn tách kiện cho nhiều tài xế thì chuông tất cả, ai nghe trước thì giữ máy). */
  calleeUserIds: string[];
  rejectedUserIds: Set<string>;
  calleeUserId?: string;
  calleeSocketId?: string;
  answeredAt?: number;
  ringTimer?: NodeJS.Timeout;
};

const RING_TIMEOUT_MS = 30_000;
const MAX_SIGNAL_BYTES = 32_000;

export const userRoom = (userId: string) => `user_${userId}`;

export class CallError extends Error {
  constructor(
    readonly code: CallErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Signaling cho cuộc gọi thoại WebRTC giữa doanh nghiệp và tài xế của đơn.
 * Âm thanh đi thẳng P2P giữa hai máy (hoặc qua TURN), chat-service chỉ chuyển
 * offer/answer/ICE candidate và giữ trạng thái đổ chuông trong bộ nhớ — chạy
 * một instance nên không cần Redis; restart thì các cuộc gọi đang diễn ra rớt.
 */
@Injectable()
export class CallService {
  private readonly logger = new Logger(CallService.name);
  private readonly calls = new Map<string, ActiveCall>();
  /** userId -> callId cho cả người gọi lẫn người đang đổ chuông, để báo máy bận. */
  private readonly callIdByUser = new Map<string, string>();
  private server!: Server;

  constructor(
    private readonly chatService: ChatService,
    private readonly orderParticipants: OrderParticipantsService,
  ) {}

  bindServer(server: Server): void {
    this.server = server;
  }

  /** STUN mặc định của Google; muốn gọi qua 4G (NAT đối xứng) thì cấu hình thêm TURN qua env. */
  iceServers(): IceServer[] {
    const split = (value?: string) =>
      (value ?? '')
        .split(',')
        .map((url) => url.trim())
        .filter(Boolean);
    const stunUrls = split(process.env.CALL_STUN_URLS ?? 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302');
    const turnUrls = split(process.env.CALL_TURN_URLS);
    const servers: IceServer[] = [];
    if (stunUrls.length) servers.push({ urls: stunUrls });
    if (turnUrls.length) {
      servers.push({
        urls: turnUrls,
        username: process.env.CALL_TURN_USERNAME,
        credential: process.env.CALL_TURN_CREDENTIAL,
      });
    }
    return servers;
  }

  async invite(
    client: CallSocket,
    orderId: string,
  ): Promise<{ callId: string; iceServers: IceServer[]; calleeName?: string }> {
    const userId = client.data.userId;
    if (this.callIdByUser.has(userId)) {
      throw new CallError('IN_CALL', 'Bạn đang trong một cuộc gọi khác.');
    }

    let participants;
    try {
      participants = await this.orderParticipants.resolveParticipants(orderId);
    } catch {
      throw new CallError('UNAVAILABLE', 'Không kiểm tra được đơn hàng lúc này. Thử lại sau.');
    }

    const callerRole = client.data.roles[0] ?? 'CUSTOMER';
    const roles = client.data.roles.map((role) => role.replace(/^ROLE_/, ''));
    let callerParty: CallParty;
    let callerName: string | undefined;
    let calleeUserIds: string[];
    /** Tên bên nhận để người gọi thấy trên màn hình gọi; tài xế gọi thì là tên người gửi trên đơn. */
    let calleeName: string | undefined;
    if (userId === participants.customerId) {
      callerParty = 'BUSINESS';
      callerName = participants.senderName;
      calleeUserIds = await this.orderParticipants.driverUserIds(participants);
      if (!calleeUserIds.length) {
        throw new CallError('NO_DRIVER', 'Đơn này chưa có tài xế nhận.');
      }
    } else if (roles.includes('DRIVER')) {
      const driver = await this.orderParticipants.resolveDriverForUser(userId);
      if (!driver || !participants.driverIds.includes(driver.id)) {
        throw new CallError('FORBIDDEN', 'Bạn không còn giữ kiện của đơn này.');
      }
      callerParty = 'DRIVER';
      callerName = driver.fullName;
      calleeName = participants.senderName;
      calleeUserIds = [participants.customerId];
    } else {
      throw new CallError('FORBIDDEN', 'Chỉ doanh nghiệp đặt đơn và tài xế của đơn được gọi thoại.');
    }

    const logMissed = (missedUserIds: string[]) =>
      this.logCall({
        orderId,
        orderCode: participants.orderCode,
        callerUserId: userId,
        callerRole,
        callerName,
        status: 'MISSED',
        missedUserIds,
      });

    const online: string[] = [];
    for (const calleeId of calleeUserIds) {
      const sockets = await this.server.in(userRoom(calleeId)).fetchSockets();
      if (sockets.length) online.push(calleeId);
    }
    if (!online.length) {
      void logMissed(calleeUserIds);
      throw new CallError(
        'OFFLINE',
        callerParty === 'BUSINESS'
          ? 'Tài xế đang không mở ứng dụng. Đã báo cuộc gọi nhỡ cho tài xế.'
          : 'Doanh nghiệp đang không mở trang quản lý. Đã báo cuộc gọi nhỡ.',
      );
    }
    const free = online.filter((calleeId) => !this.callIdByUser.has(calleeId));
    if (!free.length) {
      void logMissed(online);
      throw new CallError('BUSY', 'Người nhận đang bận cuộc gọi khác.');
    }
    // Có thể đã bị gọi tới trong lúc chờ fleet/order-service trả lời.
    if (this.callIdByUser.has(userId)) {
      throw new CallError('IN_CALL', 'Bạn đang trong một cuộc gọi khác.');
    }

    const call: ActiveCall = {
      callId: randomUUID(),
      orderId,
      orderCode: participants.orderCode,
      callerUserId: userId,
      callerRole,
      callerParty,
      callerName,
      callerSocketId: client.id,
      calleeUserIds: free,
      rejectedUserIds: new Set(),
    };
    this.calls.set(call.callId, call);
    this.callIdByUser.set(userId, call.callId);
    free.forEach((calleeId) => this.callIdByUser.set(calleeId, call.callId));
    call.ringTimer = setTimeout(() => this.end(call, 'NO_ANSWER'), RING_TIMEOUT_MS);

    this.server.to(free.map(userRoom)).emit('call_incoming', {
      callId: call.callId,
      orderId,
      orderCode: call.orderCode,
      callerParty,
      callerName,
      iceServers: this.iceServers(),
    });
    this.logger.log(`Call ${call.callId} order=${orderId} ${callerParty} ${userId} -> ${free.join(',')}`);
    return { callId: call.callId, iceServers: this.iceServers(), calleeName };
  }

  accept(client: CallSocket, callId: string): { iceServers: IceServer[] } {
    const call = this.calls.get(callId);
    const userId = client.data.userId;
    if (!call || call.answeredAt || !call.calleeUserIds.includes(userId) || call.rejectedUserIds.has(userId)) {
      throw new CallError('NOT_FOUND', 'Cuộc gọi đã kết thúc.');
    }
    clearTimeout(call.ringTimer);
    call.answeredAt = Date.now();
    call.calleeUserId = userId;
    call.calleeSocketId = client.id;

    // Các máy khác đang đổ chuông (tài xế khác của đơn, tab khác của cùng người) thôi đổ.
    const others = call.calleeUserIds.filter((id) => id !== userId);
    others.forEach((id) => this.releaseUser(id, callId));
    call.calleeUserIds = [userId];
    const otherRooms = [...others, userId].map(userRoom);
    this.server.to(otherRooms).except(client.id).emit('call_ended', { callId, reason: 'ANSWERED_ELSEWHERE' });

    this.server.to(call.callerSocketId).emit('call_accepted', { callId });
    return { iceServers: this.iceServers() };
  }

  reject(client: CallSocket, callId: string): void {
    const call = this.calls.get(callId);
    const userId = client.data.userId;
    if (!call || call.answeredAt || !call.calleeUserIds.includes(userId)) return;

    call.rejectedUserIds.add(userId);
    this.releaseUser(userId, callId);
    this.server.to(userRoom(userId)).except(client.id).emit('call_ended', { callId, reason: 'REJECTED' });
    if (call.calleeUserIds.every((id) => call.rejectedUserIds.has(id))) {
      this.end(call, 'REJECTED');
    }
  }

  hangup(client: CallSocket, callId: string): void {
    const call = this.calls.get(callId);
    if (!call) return;
    if (client.id === call.callerSocketId) {
      this.end(call, call.answeredAt ? 'HANGUP' : 'CANCELED', client.id);
    } else if (client.id === call.calleeSocketId) {
      this.end(call, 'HANGUP', client.id);
    }
  }

  relaySignal(client: CallSocket, callId: string, signal: unknown): boolean {
    const call = this.calls.get(callId);
    if (!call?.answeredAt || !call.calleeSocketId) return false;
    if (JSON.stringify(signal ?? null).length > MAX_SIGNAL_BYTES) return false;
    const target =
      client.id === call.callerSocketId
        ? call.calleeSocketId
        : client.id === call.calleeSocketId
          ? call.callerSocketId
          : undefined;
    if (!target) return false;
    this.server.to(target).emit('call_signal', { callId, signal });
    return true;
  }

  /** Mất socket của một trong hai đầu máy thì cuộc gọi không thể tiếp tục (không còn kênh signaling). */
  handleDisconnect(client: CallSocket): void {
    for (const call of [...this.calls.values()]) {
      if (client.id === call.callerSocketId) {
        this.end(call, call.answeredAt ? 'DISCONNECTED' : 'CANCELED', client.id);
      } else if (client.id === call.calleeSocketId) {
        this.end(call, 'DISCONNECTED', client.id);
      }
    }
  }

  private end(call: ActiveCall, reason: CallEndReason, initiatorSocketId?: string): void {
    if (this.calls.get(call.callId) !== call) return;
    clearTimeout(call.ringTimer);
    this.calls.delete(call.callId);
    this.releaseUser(call.callerUserId, call.callId);
    call.calleeUserIds.forEach((id) => this.releaseUser(id, call.callId));

    const rooms = [call.callerSocketId, ...call.calleeUserIds.filter((id) => !call.rejectedUserIds.has(id)).map(userRoom)];
    const emitter = initiatorSocketId ? this.server.to(rooms).except(initiatorSocketId) : this.server.to(rooms);
    emitter.emit('call_ended', { callId: call.callId, reason });

    let status: CallLogStatus;
    let durationSec: number | undefined;
    if (call.answeredAt) {
      status = 'COMPLETED';
      durationSec = Math.max(0, Math.round((Date.now() - call.answeredAt) / 1000));
    } else {
      status = reason === 'REJECTED' ? 'REJECTED' : 'MISSED';
    }
    this.logger.log(`Call ${call.callId} ended: ${reason}${durationSec !== undefined ? ` after ${durationSec}s` : ''}`);
    void this.logCall({
      orderId: call.orderId,
      orderCode: call.orderCode,
      callerUserId: call.callerUserId,
      callerRole: call.callerRole,
      callerName: call.callerName,
      status,
      durationSec,
      missedUserIds: status === 'MISSED' ? call.calleeUserIds : [],
    });
  }

  private releaseUser(userId: string, callId: string): void {
    if (this.callIdByUser.get(userId) === callId) this.callIdByUser.delete(userId);
  }

  private async logCall(input: {
    orderId: string;
    orderCode?: string;
    callerUserId: string;
    callerRole: string;
    callerName?: string;
    status: CallLogStatus;
    durationSec?: number;
    missedUserIds: string[];
  }): Promise<void> {
    try {
      const saved = await this.chatService.saveCallLog({
        orderId: input.orderId,
        orderCode: input.orderCode,
        callerId: input.callerUserId,
        callerRole: input.callerRole,
        callerName: input.callerName,
        status: input.status,
        durationSec: input.durationSec,
        missedUserIds: input.missedUserIds,
      });
      this.server.to(`order_${input.orderId}`).emit('receive_message', saved);
    } catch (error: any) {
      this.logger.warn(`Could not log call for order ${input.orderId}: ${error.message}`);
    }
  }
}
