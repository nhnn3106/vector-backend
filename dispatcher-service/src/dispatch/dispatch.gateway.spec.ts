import { Server } from 'socket.io';
import { DispatchGateway } from './dispatch.gateway';

describe('DispatchGateway — nhiều socket cho một tài xế', () => {
  const driverId = 'driver-02';
  const room = `driver:${driverId}`;
  let io: Server;
  let gateway: DispatchGateway;

  /** Giả lập một socket đã vào room của tài xế (như sau handleConnection). */
  const joinRoom = (socketId: string) =>
    io.of('/').adapter.addAll(socketId, new Set([socketId, room]));
  const leaveRoom = (socketId: string) => io.of('/').adapter.delAll(socketId);

  beforeEach(() => {
    // Không attach HTTP server: chỉ cần adapter/room thật, không mở cổng nào.
    io = new Server();
    gateway = new DispatchGateway({} as any);
    gateway.server = io;
  });

  it('socket của tài xế vào room driver:<id>, socket không có driverId thì không', () => {
    const driverSocket = { id: 's1', data: { driverId }, join: jest.fn() };
    const adminSocket = { id: 's2', data: {}, join: jest.fn() };

    gateway.handleConnection(driverSocket as any);
    gateway.handleConnection(adminSocket as any);

    expect(driverSocket.join).toHaveBeenCalledWith(room);
    expect(adminSocket.join).not.toHaveBeenCalled();
  });

  it('điện thoại + simulator cùng kết nối: offer gửi tới room, không chỉ socket sau cùng', () => {
    joinRoom('phone');
    joinRoom('simulator');
    const to = jest.spyOn(io, 'to');

    gateway.emitManifestOffered(driverId, { id: 'm1' });

    expect(to).toHaveBeenCalledWith(room);
    expect(io.of('/').adapter.rooms.get(room)?.size).toBe(2);
  });

  it('một thiết bị ngắt thì thiết bị còn lại vẫn nhận sự kiện', () => {
    joinRoom('phone');
    joinRoom('simulator');
    leaveRoom('simulator');
    const to = jest.spyOn(io, 'to');

    gateway.emitManifestUpdated(driverId, { id: 'm1' });
    gateway.emitAccidentCheckRequired(driverId, { incidentId: 'i1' });

    expect(to).toHaveBeenCalledTimes(2);
    expect(to).toHaveBeenNthCalledWith(1, room);
    expect(to).toHaveBeenNthCalledWith(2, room);
  });

  it('tài xế không có socket nào thì không emit riêng cho tài xế', () => {
    const to = jest.spyOn(io, 'to');

    gateway.emitManifestUpdated(driverId, { id: 'm1' });
    gateway.emitManifestAddonResolved(driverId, 'manifest.addon.expired', {});

    expect(to).not.toHaveBeenCalled();
  });
});
