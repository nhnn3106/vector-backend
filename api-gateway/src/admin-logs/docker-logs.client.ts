import { Injectable } from '@nestjs/common';
import { request, type RequestOptions } from 'node:http';

export type DockerContainerSummary = {
  Id: string;
  Names: string[];
  State: string;
  Status: string;
  Labels: Record<string, string>;
};

export type RawLogLine = {
  stream: 'stdout' | 'stderr';
  /** Dòng log đã bỏ phần thời gian Docker gắn vào (timestamps=1). */
  text: string;
  /** Thời điểm Docker nhận dòng log, ISO-8601 (RFC3339Nano). */
  time: string | null;
};

/**
 * Gọi Docker Engine API chỉ để ĐỌC: liệt kê container và lấy log.
 *
 * Trên máy chủ gateway không chạm trực tiếp vào /var/run/docker.sock mà đi qua
 * container `docker-socket-proxy` (chỉ mở CONTAINERS, chặn mọi lệnh POST/DELETE),
 * cấu hình bằng DOCKER_API_URL. Khi chạy gateway ngoài Docker có thể trỏ thẳng
 * socket bằng DOCKER_SOCKET (vd `/var/run/docker.sock` hoặc `\\.\pipe\docker_engine`).
 */
@Injectable()
export class DockerLogsClient {
  private readonly apiUrl = process.env.DOCKER_API_URL;
  private readonly socketPath = process.env.DOCKER_SOCKET;

  isConfigured(): boolean {
    return Boolean(this.apiUrl || this.socketPath);
  }

  async listContainers(): Promise<DockerContainerSummary[]> {
    const body = await this.get('/containers/json?all=1');
    return JSON.parse(body.toString('utf8')) as DockerContainerSummary[];
  }

  async getLogs(
    containerId: string,
    options: { tail: number; sinceSeconds?: number },
  ): Promise<RawLogLine[]> {
    const params = new URLSearchParams({
      stdout: '1',
      stderr: '1',
      timestamps: '1',
      tail: String(options.tail),
    });
    if (options.sinceSeconds) {
      params.set(
        'since',
        String(Math.floor(Date.now() / 1000) - options.sinceSeconds),
      );
    }
    const body = await this.get(
      `/containers/${encodeURIComponent(containerId)}/logs?${params.toString()}`,
    );
    return parseDockerLogStream(body);
  }

  private get(path: string): Promise<Buffer> {
    const options: RequestOptions = { method: 'GET', timeout: 10_000 };
    if (this.socketPath) {
      options.socketPath = this.socketPath;
      options.path = path;
    } else {
      const base = new URL(this.apiUrl as string);
      options.hostname = base.hostname;
      options.port = base.port || 2375;
      options.path = path;
    }

    return new Promise((resolve, reject) => {
      const req = request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          if ((res.statusCode ?? 500) >= 400) {
            reject(
              new DockerApiError(
                res.statusCode ?? 500,
                body.toString('utf8').slice(0, 300),
              ),
            );
            return;
          }
          resolve(body);
        });
        res.on('error', reject);
      });
      req.on('timeout', () =>
        req.destroy(new Error('Docker API không trả lời sau 10 giây')),
      );
      req.on('error', reject);
      req.end();
    });
  }
}

export class DockerApiError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(`Docker API ${statusCode}: ${message}`);
  }
}

const TIMESTAMP_PREFIX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) ?/;

/**
 * Container chạy không có TTY (mặc định của compose) trả log dạng "multiplexed":
 * mỗi khung gồm 8 byte đầu [loại luồng, 0, 0, 0, độ dài uint32 big-endian] rồi tới
 * dữ liệu. Container có TTY trả văn bản thô — nhận ra bằng byte đầu không khớp khung.
 */
export function parseDockerLogStream(body: Buffer): RawLogLine[] {
  const pieces: { stream: 'stdout' | 'stderr'; text: string }[] = [];
  if (isMultiplexed(body)) {
    let offset = 0;
    while (offset + 8 <= body.length) {
      const type = body[offset];
      const size = body.readUInt32BE(offset + 4);
      const end = Math.min(offset + 8 + size, body.length);
      const stream = type === 2 ? 'stderr' : 'stdout';
      const text = body.subarray(offset + 8, end).toString('utf8');
      // Một dòng dài có thể bị Docker cắt thành nhiều khung liền nhau cùng luồng.
      const last = pieces[pieces.length - 1];
      if (last && last.stream === stream && !last.text.endsWith('\n'))
        last.text += text;
      else pieces.push({ stream, text });
      offset = end;
    }
  } else {
    pieces.push({ stream: 'stdout', text: body.toString('utf8') });
  }

  const lines: RawLogLine[] = [];
  for (const piece of pieces) {
    for (const raw of piece.text.split('\n')) {
      if (!raw) continue;
      const match = TIMESTAMP_PREFIX.exec(raw);
      lines.push({
        stream: piece.stream,
        time: match ? match[1] : null,
        text: (match ? raw.slice(match[0].length) : raw).replace(/\r$/, ''),
      });
    }
  }
  return lines;
}

function isMultiplexed(body: Buffer): boolean {
  return (
    body.length >= 8 &&
    body[0] <= 2 &&
    body[1] === 0 &&
    body[2] === 0 &&
    body[3] === 0
  );
}
