/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- mock Docker/service bằng hàm async gọn nhất */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AdminLogsController } from './admin-logs.controller';
import { AdminLogsService, detectLevel, redact } from './admin-logs.service';
import {
  DockerLogsClient,
  parseDockerLogStream,
  type DockerContainerSummary,
} from './docker-logs.client';

function frame(stream: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

describe('parseDockerLogStream', () => {
  it('tách khung stdout/stderr và thời gian Docker gắn vào', () => {
    const body = Buffer.concat([
      frame(
        1,
        '2026-12-11T03:00:00.123456789Z Started IamServiceApplication\n',
      ),
      frame(2, '2026-12-11T03:00:01.000000000Z ERROR boom\n'),
    ]);
    expect(parseDockerLogStream(body)).toEqual([
      {
        stream: 'stdout',
        time: '2026-12-11T03:00:00.123456789Z',
        text: 'Started IamServiceApplication',
      },
      {
        stream: 'stderr',
        time: '2026-12-11T03:00:01.000000000Z',
        text: 'ERROR boom',
      },
    ]);
  });

  it('ghép dòng dài bị cắt thành nhiều khung', () => {
    const body = Buffer.concat([
      frame(1, '2026-12-11T03:00:00Z phần đầu '),
      frame(1, 'phần sau\n'),
    ]);
    expect(parseDockerLogStream(body).map((line) => line.text)).toEqual([
      'phần đầu phần sau',
    ]);
  });

  it('container có TTY trả văn bản thô', () => {
    const body = Buffer.from('2026-12-11T03:00:00Z hello\r\nworld\n');
    expect(parseDockerLogStream(body)).toEqual([
      { stream: 'stdout', time: '2026-12-11T03:00:00Z', text: 'hello' },
      { stream: 'stdout', time: null, text: 'world' },
    ]);
  });
});

describe('detectLevel', () => {
  it.each([
    ['2026-12-11 INFO 1 --- [main] o.s.Started', 'INFO'],
    ['2026-12-11 ERROR 1 --- [nio] c.Foo : failed', 'ERROR'],
    ['2026-12-11  WARN 1 --- [nio] c.Foo : slow', 'WARN'],
    ['[Nest] 1  - 12/11/2026  LOG [RoutesResolver] Mapped', 'INFO'],
    ['INFO:     10.0.0.1 - "GET /health" 200', 'INFO'],
    ['2026 INFO c.Foo : request had no ERROR', 'INFO'],
    ['\tat fit.iuh.Foo.bar(Foo.java:12)', 'ERROR'],
    ['java.lang.IllegalStateException: x', 'ERROR'],
    ['plain line', 'OTHER'],
  ])('%s → %s', (text, level) => {
    expect(detectLevel(text)).toBe(level);
  });
});

describe('redact', () => {
  it('che token, JWT và mật khẩu', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    expect(redact('Authorization: Bearer abc.def.ghi')).toBe(
      'Authorization: Bearer ***',
    );
    expect(redact(`token=${jwt} ok`)).toBe('token=***jwt*** ok');
    expect(redact('{"password":"Abcd@1234","phone":"0399"}')).toBe(
      '{"password":"***","phone":"0399"}',
    );
    expect(redact('api_key=sk-123 done')).toBe('api_key=*** done');
  });
});

describe('AdminLogsService', () => {
  const containers: DockerContainerSummary[] = [
    {
      Id: 'old',
      Names: ['/vector_iam_old'],
      State: 'exited',
      Status: 'Exited',
      Labels: { 'com.docker.compose.service': 'iam-service' },
    },
    {
      Id: 'iam',
      Names: ['/vector_iam_service'],
      State: 'running',
      Status: 'Up 2 hours (healthy)',
      Labels: { 'com.docker.compose.service': 'iam-service' },
    },
    {
      Id: 'nginx',
      Names: ['/nginx'],
      State: 'running',
      Status: 'Up',
      Labels: { 'com.docker.compose.service': 'nginx' },
    },
  ];
  const docker = {
    isConfigured: () => true,
    listContainers: jest.fn(async () => containers),
    getLogs: jest.fn(async () =>
      parseDockerLogStream(
        Buffer.concat([
          frame(1, '2026-12-11T03:00:00Z \x1b[32mINFO\x1b[0m started\n'),
          frame(
            2,
            '2026-12-11T03:00:01Z ERROR phone-verify failed password=secret\n',
          ),
          frame(1, '2026-12-11T03:00:02Z WARN slow phone-verify\n'),
        ]),
      ),
    ),
  } as unknown as DockerLogsClient;
  const service = new AdminLogsService(docker);

  it('chỉ liệt kê service trong danh sách cho phép, ưu tiên container đang chạy', async () => {
    expect(await service.listServices()).toEqual([
      {
        service: 'iam-service',
        container: 'vector_iam_service',
        state: 'running',
        status: 'Up 2 hours (healthy)',
      },
    ]);
  });

  it('lọc theo mức + từ khoá, bỏ mã màu và che bí mật', async () => {
    const result = await service.readLogs('iam-service', {
      tail: 100,
      levels: ['ERROR', 'WARN'],
      search: 'PHONE-VERIFY',
    });
    expect(docker.getLogs).toHaveBeenLastCalledWith('iam', {
      tail: 10_000,
      sinceSeconds: undefined,
    });
    expect(result.lines.map((line) => [line.level, line.text])).toEqual([
      ['ERROR', 'ERROR phone-verify failed password=***'],
      ['WARN', 'WARN slow phone-verify'],
    ]);
  });

  it('không đọc log container ngoài danh sách', async () => {
    await expect(service.readLogs('nginx', { tail: 10 })).rejects.toThrow(
      'nginx',
    );
  });
});

describe('AdminLogsController', () => {
  const logs = {
    listServices: jest.fn(async () => []),
    readLogs: jest.fn(async () => ({
      service: 'x',
      container: 'x',
      lines: [],
      scanned: 0,
    })),
  } as unknown as AdminLogsService;
  const controller = new AdminLogsController(logs);

  it('chặn người không phải SUPER_ADMIN', async () => {
    await expect(controller.services('BUSINESS', 'u1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.services(undefined, 'u1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.read(
        'iam-service',
        '10',
        undefined,
        undefined,
        undefined,
        'DRIVER',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('SUPER_ADMIN đọc được, tham số bị kẹp trong giới hạn', async () => {
    await controller.read(
      'iam-service',
      '999999',
      '0',
      'error,warn',
      '  boom  ',
      'BUSINESS,SUPER_ADMIN',
      'u1',
    );
    expect(logs.readLogs).toHaveBeenLastCalledWith('iam-service', {
      tail: 2000,
      sinceMinutes: 1,
      levels: ['ERROR', 'WARN'],
      search: 'boom',
    });
  });

  it('service lạ trả 404', async () => {
    const real = new AdminLogsController(
      new AdminLogsService({
        isConfigured: () => true,
        listContainers: async () => [],
        getLogs: async () => [],
      } as unknown as DockerLogsClient),
    );
    await expect(
      real.read(
        'nginx',
        undefined,
        undefined,
        undefined,
        undefined,
        'SUPER_ADMIN',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
