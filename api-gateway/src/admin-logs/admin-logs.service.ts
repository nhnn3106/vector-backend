import { Injectable } from '@nestjs/common';
import {
  DockerLogsClient,
  type DockerContainerSummary,
  type RawLogLine,
} from './docker-logs.client';

export type LogLevel = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | 'OTHER';

export type LogLine = {
  time: string | null;
  stream: 'stdout' | 'stderr';
  level: LogLevel;
  text: string;
};

export type LogServiceInfo = {
  service: string;
  container: string;
  state: string;
  status: string;
};

export type LogQuery = {
  tail: number;
  sinceMinutes?: number;
  levels?: LogLevel[];
  search?: string;
};

/**
 * Service compose được phép xem log. Chỉ dịch vụ của hệ thống: không bao giờ trả
 * log của container lạ chạy chung máy (vd nginx, certbot). Ghi đè bằng
 * LOG_VIEWER_SERVICES (danh sách phân cách bằng dấu phẩy).
 */
const DEFAULT_SERVICES = [
  'api-gateway',
  'iam-service',
  'fleet-service',
  'order-service',
  'payment-service',
  'location-service',
  'dispatcher-service',
  'ai-routing-service',
  'ai-routing-pricing',
  'storage-service',
  'notification-service',
  'chat-service',
  'osrm',
  'redis',
  'rabbitmq',
];

export const MAX_TAIL = 2000;
/** Khi lọc theo mức/từ khoá thì đọc rộng hơn để vẫn còn đủ dòng khớp sau khi lọc. */
const FILTER_SCAN_LINES = 10_000;

// Mã màu ANSI (Nest, Spring Boot in màu khi chạy trong container).
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;

/**
 * Che bí mật thường gặp trong log trước khi trả về trình duyệt: token Bearer,
 * JWT, tham số password/secret/api key. Admin cần đọc lỗi chứ không cần bí mật.
 */
const REDACTIONS: [RegExp, string][] = [
  [/((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***'],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '***jwt***'],
  [
    /((?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?)[^\s"',}&]+/gi,
    '$1***',
  ],
];

export function redact(text: string): string {
  return REDACTIONS.reduce(
    (value, [pattern, replacement]) => value.replace(pattern, replacement),
    text,
  );
}

const LEVEL_TOKEN =
  /\b(ERROR|FATAL|SEVERE|CRITICAL|WARN(?:ING)?|INFO|LOG|DEBUG|TRACE|VERBOSE)\b/;

/**
 * Mức log lấy theo từ khoá mức ĐẦU TIÊN trong dòng (Spring: "... ERROR 1 --- [...]",
 * Nest: "LOG [Router]", uvicorn: "INFO:"), để một dòng INFO có nhắc chữ "ERROR"
 * trong nội dung không bị xếp nhầm. Dòng không có mức nhưng là stack trace
 * (Java "\tat ...", Python Traceback, "...Exception:") tính là ERROR.
 */
export function detectLevel(text: string): LogLevel {
  const token = LEVEL_TOKEN.exec(text)?.[1];
  switch (token) {
    case 'ERROR':
    case 'FATAL':
    case 'SEVERE':
    case 'CRITICAL':
      return 'ERROR';
    case 'WARN':
    case 'WARNING':
      return 'WARN';
    case 'INFO':
    case 'LOG':
      return 'INFO';
    case 'DEBUG':
    case 'TRACE':
    case 'VERBOSE':
      return 'DEBUG';
  }
  if (
    /^\s+at\s|^Traceback \(most recent|^[\w.$]+(Exception|Error)(:|$)|^Caused by:/.test(
      text,
    )
  )
    return 'ERROR';
  return 'OTHER';
}

export class UnknownServiceError extends Error {}
export class LogViewerNotConfiguredError extends Error {}

@Injectable()
export class AdminLogsService {
  private readonly allowedServices = (
    process.env.LOG_VIEWER_SERVICES || DEFAULT_SERVICES.join(',')
  )
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  constructor(private readonly docker: DockerLogsClient) {}

  async listServices(): Promise<LogServiceInfo[]> {
    const containers = await this.containers();
    return this.allowedServices
      .map((service) => {
        const container = containers.get(service);
        return container
          ? {
              service,
              container:
                container.Names[0]?.replace(/^\//, '') ??
                container.Id.slice(0, 12),
              state: container.State,
              status: container.Status,
            }
          : null;
      })
      .filter((item): item is LogServiceInfo => item !== null);
  }

  async readLogs(
    service: string,
    query: LogQuery,
  ): Promise<{
    service: string;
    container: string;
    lines: LogLine[];
    scanned: number;
  }> {
    if (!this.allowedServices.includes(service))
      throw new UnknownServiceError(service);
    const container = (await this.containers()).get(service);
    if (!container) throw new UnknownServiceError(service);

    const filtering = Boolean(query.search || query.levels?.length);
    const raw = await this.docker.getLogs(container.Id, {
      tail: filtering ? FILTER_SCAN_LINES : query.tail,
      sinceSeconds: query.sinceMinutes ? query.sinceMinutes * 60 : undefined,
    });

    const search = query.search?.toLowerCase();
    const levels = query.levels?.length ? new Set(query.levels) : null;
    const lines: LogLine[] = [];
    for (const line of raw) {
      const parsed = toLogLine(line);
      if (levels && !levels.has(parsed.level)) continue;
      if (search && !parsed.text.toLowerCase().includes(search)) continue;
      lines.push(parsed);
    }

    return {
      service,
      container:
        container.Names[0]?.replace(/^\//, '') ?? container.Id.slice(0, 12),
      lines: lines.slice(-query.tail),
      scanned: raw.length,
    };
  }

  /** Container theo tên service compose (nhãn com.docker.compose.service). */
  private async containers(): Promise<Map<string, DockerContainerSummary>> {
    if (!this.docker.isConfigured()) throw new LogViewerNotConfiguredError();
    const byService = new Map<string, DockerContainerSummary>();
    for (const container of await this.docker.listContainers()) {
      const service = container.Labels?.['com.docker.compose.service'];
      if (!service) continue;
      // Có nhiều bản (container cũ đã dừng + bản đang chạy): ưu tiên bản đang chạy.
      const current = byService.get(service);
      if (
        !current ||
        (current.State !== 'running' && container.State === 'running')
      ) {
        byService.set(service, container);
      }
    }
    return byService;
  }
}

function toLogLine(line: RawLogLine): LogLine {
  const text = redact(line.text.replace(ANSI, ''));
  return {
    time: line.time,
    stream: line.stream,
    level: detectLevel(text),
    text,
  };
}
