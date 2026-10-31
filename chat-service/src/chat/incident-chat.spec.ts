import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { incidentCode, isSupportUser, threadFromPayload, threadRoom } from './chat-thread';
import { IncidentParticipants, IncidentParticipantsService } from './incident-participants.service';
import { CallError, CallService } from './call.service';

const DRIVER_USER = 'driver-user';
const OTHER_DRIVER_USER = 'other-driver-user';
const ADMIN_USER = 'admin-user';

const participants = (overrides: Partial<IncidentParticipants> = {}): IncidentParticipants => ({
  incidentId: 'abcdef12-0000-0000-0000-000000000000',
  incidentCode: 'INC-abcdef',
  driverId: 'driver-1',
  driverUserId: DRIVER_USER,
  driverName: 'Nguyễn Văn A',
  closed: false,
  ...overrides,
});

const incidentService = (value: IncidentParticipants) => {
  const service = new IncidentParticipantsService({} as never);
  service.resolve = async () => value;
  return service;
};

/** Server socket.io giả: chỉ đủ cho invite (fetchSockets theo phòng, emit). */
function fakeServer(onlineByRoom: Record<string, string[]>) {
  const emitted: Array<{ rooms: string | string[]; event: string; payload: any }> = [];
  const server = {
    in: (room: string) => ({
      fetchSockets: async () => (onlineByRoom[room] ?? []).map((userId) => ({ data: { userId } })),
    }),
    to: (rooms: string | string[]) => ({
      emit: (event: string, payload: any) => emitted.push({ rooms, event, payload }),
      except: () => ({ emit: (event: string, payload: any) => emitted.push({ rooms, event, payload }) }),
    }),
  };
  return { server, emitted };
}

const chatServiceStub = { saveCallLog: async () => ({}) } as never;

function callService(value: IncidentParticipants, online: Record<string, string[]>) {
  const service = new CallService(chatServiceStub, {} as never, incidentService(value));
  const { server, emitted } = fakeServer(online);
  service.bindServer(server as never);
  return { service, emitted };
}

const socket = (userId: string, roles: string[]) => ({ id: `socket-${userId}`, data: { userId, roles } }) as never;

describe('chat-thread', () => {
  it('nhận đúng một trong orderId / incidentId', () => {
    assert.deepEqual(threadFromPayload({ orderId: 'o1' }), { kind: 'ORDER', id: 'o1' });
    assert.deepEqual(threadFromPayload({ incidentId: 'i1' }), { kind: 'INCIDENT', id: 'i1' });
    assert.equal(threadFromPayload({ orderId: 'o1', incidentId: 'i1' }), undefined);
    assert.equal(threadFromPayload({}), undefined);
    assert.equal(threadFromPayload(null), undefined);
  });

  it('tách phòng đơn và phòng sự cố', () => {
    assert.equal(threadRoom({ kind: 'ORDER', id: 'x' }), 'order_x');
    assert.equal(threadRoom({ kind: 'INCIDENT', id: 'x' }), 'incident_x');
    assert.equal(incidentCode('abcdef12-3456'), 'INC-abcdef');
  });

  it('chỉ SUPER_ADMIN là quản trị viên hỗ trợ', () => {
    assert.equal(isSupportUser(['ROLE_SUPER_ADMIN']), true);
    assert.equal(isSupportUser(['SUPER_ADMIN']), true);
    assert.equal(isSupportUser(['ROLE_DRIVER']), false);
    assert.equal(isSupportUser(['ROLE_CUSTOMER']), false);
  });
});

describe('IncidentParticipantsService.canAccess', () => {
  const service = new IncidentParticipantsService({} as never);

  it('cho tài xế của sự cố và admin', () => {
    assert.equal(service.canAccess({ id: DRIVER_USER, roles: ['ROLE_DRIVER'] }, participants()), true);
    assert.equal(service.canAccess({ id: ADMIN_USER, roles: ['ROLE_SUPER_ADMIN'] }, participants()), true);
  });

  it('chặn tài xế khác và doanh nghiệp', () => {
    assert.equal(service.canAccess({ id: OTHER_DRIVER_USER, roles: ['ROLE_DRIVER'] }, participants()), false);
    assert.equal(service.canAccess({ id: 'business', roles: ['ROLE_CUSTOMER'] }, participants()), false);
  });

  it('không tra được tài khoản tài xế thì chỉ admin vào được', () => {
    const p = participants({ driverUserId: undefined });
    assert.equal(service.canAccess({ id: DRIVER_USER, roles: ['ROLE_DRIVER'] }, p), false);
    assert.equal(service.canAccess({ id: ADMIN_USER, roles: ['ROLE_SUPER_ADMIN'] }, p), true);
  });
});

describe('CallService — gọi thoại sự cố', () => {
  const thread = { kind: 'INCIDENT' as const, id: participants().incidentId };

  it('admin gọi thì đổ chuông máy tài xế', async () => {
    const { service, emitted } = callService(participants(), { [`user_${DRIVER_USER}`]: [DRIVER_USER] });
    const result = await service.invite(socket(ADMIN_USER, ['ROLE_SUPER_ADMIN']), thread);
    service.hangup(socket(ADMIN_USER, ['ROLE_SUPER_ADMIN']), result.callId);
    assert.equal(result.calleeName, 'Nguyễn Văn A');
    const incoming = emitted.find((item) => item.event === 'call_incoming');
    assert.deepEqual(incoming?.rooms, [`user_${DRIVER_USER}`]);
    assert.equal(incoming?.payload.callerParty, 'ADMIN');
    assert.equal(incoming?.payload.incidentCode, 'INC-abcdef');
    assert.equal(incoming?.payload.orderId, undefined);
  });

  it('tài xế gọi thì đổ chuông mọi admin đang online', async () => {
    const { service, emitted } = callService(participants(), {
      support_admins: [ADMIN_USER, 'admin-2', ADMIN_USER],
      [`user_${ADMIN_USER}`]: [ADMIN_USER],
      'user_admin-2': ['admin-2'],
    });
    const result = await service.invite(socket(DRIVER_USER, ['ROLE_DRIVER']), thread);
    service.hangup(socket(DRIVER_USER, ['ROLE_DRIVER']), result.callId);
    assert.equal(result.calleeName, 'Quản trị viên');
    const incoming = emitted.find((item) => item.event === 'call_incoming');
    assert.deepEqual(incoming?.rooms, [`user_${ADMIN_USER}`, 'user_admin-2']);
    assert.equal(incoming?.payload.callerParty, 'DRIVER');
  });

  it('không admin nào online thì báo OFFLINE', async () => {
    const { service } = callService(participants(), {});
    await assert.rejects(
      service.invite(socket(DRIVER_USER, ['ROLE_DRIVER']), thread),
      (error: unknown) => error instanceof CallError && error.code === 'OFFLINE',
    );
  });

  it('tài xế khác không gọi được vào sự cố', async () => {
    const { service } = callService(participants(), { support_admins: [ADMIN_USER] });
    await assert.rejects(
      service.invite(socket(OTHER_DRIVER_USER, ['ROLE_DRIVER']), thread),
      (error: unknown) => error instanceof CallError && error.code === 'FORBIDDEN',
    );
  });

  it('sự cố đã xử lý xong thì không gọi được', async () => {
    const { service } = callService(participants({ closed: true }), { [`user_${DRIVER_USER}`]: [DRIVER_USER] });
    await assert.rejects(
      service.invite(socket(ADMIN_USER, ['ROLE_SUPER_ADMIN']), thread),
      (error: unknown) => error instanceof CallError && error.code === 'FORBIDDEN',
    );
  });
});
