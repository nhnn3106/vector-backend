import { createHmac } from 'node:crypto';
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

    expect(driverSocket.join).toHaveBeenCalledWith([room]);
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

describe('DispatchGateway — cảnh báo chỉ tới back-office và doanh nghiệp chủ đơn', () => {
  const secret = 'gateway-spec-secret';
  const previousSecret = process.env.JWT_SECRET;
  let io: Server;
  let gateway: DispatchGateway;
  let middleware: (socket: any, next: (error?: Error) => void) => unknown;

  const signToken = (claims: Record<string, unknown>) => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const header = encode({ alg: 'HS256', typ: 'JWT' });
    const body = encode({
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...claims,
    });
    const signature = createHmac('sha256', secret)
      .update(`${header}.${body}`)
      .digest('base64url');
    return `${header}.${body}.${signature}`;
  };

  /**
   * Socket giả đi đủ đường thật: middleware xác thực JWT -> handleConnection ->
   * adapter in-memory của socket.io. Adapter gọi notifyOutgoingListeners với
   * mọi gói thực sự gửi tới socket, nên `received` là đúng những gì client nhận
   * — kể cả khi ai đó quay lại dùng server.emit (phát cho mọi socket).
   */
  const connect = async (id: string, claims: Record<string, unknown>) => {
    const nsp = io.of('/');
    const received: Array<{ event: string; payload: any }> = [];
    const socket: any = {
      id,
      handshake: { auth: { token: signToken(claims) }, query: {}, headers: {} },
      data: {},
      client: { writeToEngine: jest.fn() },
      notifyOutgoingListeners: (packet: { data: [string, any] }) =>
        received.push({ event: packet.data[0], payload: packet.data[1] }),
      join: (rooms: string | string[]) =>
        nsp.adapter.addAll(id, new Set([id, ...[rooms].flat()])),
    };
    await new Promise<void>((resolve, reject) =>
      middleware(socket, (error) => (error ? reject(error) : resolve())),
    );
    // Socket thật luôn ở room trùng id của nó (để server.emit tới được).
    nsp.adapter.addAll(id, new Set([id]));
    nsp.sockets.set(id, socket);
    gateway.handleConnection(socket);
    return received;
  };

  const roomsOf = (id: string) => [
    ...(io.of('/').adapter.socketRooms(id) ?? []),
  ];

  beforeAll(() => {
    process.env.JWT_SECRET = secret;
  });

  afterAll(() => {
    process.env.JWT_SECRET = previousSecret;
  });

  beforeEach(() => {
    io = new Server();
    gateway = new DispatchGateway({
      get: jest.fn().mockResolvedValue(null),
    } as any);
    gateway.server = io;
    gateway.afterInit({
      use: (fn: typeof middleware) => {
        middleware = fn;
      },
    } as any);
  });

  it('vào room theo vai trò trong JWT: staff, business:<sub>, còn lại (kể cả DISPATCHER đã gỡ) không room nào', async () => {
    await connect('admin', { sub: 'u-admin', roles: ['SUPER_ADMIN'] });
    await connect('dispatcher', { sub: 'u-disp', roles: ['DISPATCHER'] });
    await connect('biz', { sub: 'biz-01', roles: ['BUSINESS'] });
    await connect('driver-web', { sub: 'u-drv', roles: ['DRIVER'] });

    expect(roomsOf('admin')).toEqual(['admin', 'staff']);
    expect(roomsOf('dispatcher')).toEqual(['dispatcher']);
    expect(roomsOf('biz')).toEqual(['biz', 'business:biz-01']);
    expect(roomsOf('driver-web')).toEqual(['driver-web']);
  });

  it('dispatcher.manual_intervention_required: back-office thấy đủ, mỗi DN chỉ thấy đơn của mình', async () => {
    const staff = await connect('admin', {
      sub: 'u-admin',
      roles: ['SUPER_ADMIN'],
    });
    const biz01 = await connect('biz01', {
      sub: 'biz-01',
      roles: ['BUSINESS'],
    });
    const biz02 = await connect('biz02', {
      sub: 'biz-02',
      roles: ['BUSINESS'],
    });
    const biz03 = await connect('biz03', {
      sub: 'biz-03',
      roles: ['BUSINESS'],
    });
    const driverWeb = await connect('driver-web', {
      sub: 'u-drv',
      roles: ['DRIVER'],
    });

    gateway.emitManualInterventionRequired(
      {
        orderIds: ['order-b1', 'order-b2', 'order-unknown'],
        reason: 'Goods already picked up by driver drv-7 before their accident',
        zoneId: 'HCM-ALL',
      },
      new Map([
        ['order-b1', 'biz-01'],
        ['order-b2', 'biz-02'],
      ]),
    );

    expect(staff).toHaveLength(1);
    expect(staff[0].payload.orderIds).toEqual([
      'order-b1',
      'order-b2',
      'order-unknown',
    ]);
    expect(biz01).toEqual([
      expect.objectContaining({
        event: 'dispatcher.manual_intervention_required',
        payload: expect.objectContaining({ orderIds: ['order-b1'] }),
      }),
    ]);
    expect(biz02.map((message) => message.payload.orderIds)).toEqual([
      ['order-b2'],
    ]);
    expect(biz03).toEqual([]);
    expect(driverWeb).toEqual([]);
  });

  it('incidentAlert (S19): DN khác không nhận gì, DN chủ đơn chỉ nhận thông báo chung', async () => {
    const staff = await connect('admin', {
      sub: 'u-admin',
      roles: ['SUPER_ADMIN'],
    });
    const biz01 = await connect('biz01', {
      sub: 'biz-01',
      roles: ['BUSINESS'],
    });
    const biz02 = await connect('biz02', {
      sub: 'biz-02',
      roles: ['BUSINESS'],
    });

    gateway.emitIncidentAlert(
      {
        title: 'TAI NẠN',
        message: 'Tài xế drv-7 gặp tai nạn: tông xe ở cầu Sài Gòn',
        incidentId: 'inc-1',
        type: 'ACCIDENT',
      },
      new Map([['order-b1', 'biz-01']]),
    );

    expect(staff.map((message) => message.payload.message)).toEqual([
      'Tài xế drv-7 gặp tai nạn: tông xe ở cầu Sài Gòn',
    ]);
    expect(biz01).toHaveLength(1);
    expect(biz01[0].event).toBe('incidentAlert');
    expect(biz01[0].payload).toEqual(
      expect.objectContaining({
        incidentId: 'inc-1',
        type: 'ACCIDENT',
        orderIds: ['order-b1'],
      }),
    );
    expect(JSON.stringify(biz01[0].payload)).not.toMatch(/drv-7|cầu Sài Gòn/);
    expect(biz02).toEqual([]);
  });

  it('incidentAlert không tra được chủ đơn thì chỉ back-office nhận', async () => {
    const staff = await connect('admin', {
      sub: 'u-admin',
      roles: ['SUPER_ADMIN'],
    });
    const biz01 = await connect('biz01', {
      sub: 'biz-01',
      roles: ['BUSINESS'],
    });

    gateway.emitIncidentAlert({ title: 'x', message: 'y', type: 'OTHER' });

    expect(staff).toHaveLength(1);
    expect(biz01).toEqual([]);
  });

  it('manifest.updated của chuyến chưa có tài xế chỉ tới back-office', async () => {
    const staff = await connect('admin', {
      sub: 'u-admin',
      roles: ['SUPER_ADMIN'],
    });
    const biz01 = await connect('biz01', {
      sub: 'biz-01',
      roles: ['BUSINESS'],
    });
    const driverWeb = await connect('driver-web', {
      sub: 'u-drv',
      roles: ['DRIVER'],
    });

    gateway.emitManifestUpdatedToStaff({
      id: 'mnf-1',
      stops: [{ customerName: 'Nguyễn Văn A', customerPhone: '0900000000' }],
    });

    expect(staff.map((message) => message.event)).toEqual(['manifest.updated']);
    expect(biz01).toEqual([]);
    expect(driverWeb).toEqual([]);
  });

  it('chào/nhận/từ chối chuyến chỉ tới tài xế đó, không phát chuyến cho socket khác', async () => {
    const staff = await connect('staff-x', { sub: 'admin-1', roles: ['SUPER_ADMIN'] });
    const biz01 = await connect('biz-x', { sub: 'biz-01', roles: ['BUSINESS'] });
    const otherDriver = await connect('driver-x', { sub: 'u-drv', roles: ['DRIVER'] });
    const manifest = { id: 'mnf-1', stops: [{ customerName: 'Nguyễn Văn A', customerPhone: '0900000000' }] };

    gateway.emitManifestOffered('driver-02', manifest);
    gateway.emitManifestAccepted('driver-02', manifest);
    gateway.emitManifestRejected('driver-02', manifest);

    expect(staff).toEqual([]);
    expect(biz01).toEqual([]);
    expect(otherDriver).toEqual([]);
  });
});
