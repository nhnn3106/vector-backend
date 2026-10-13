import { UuidSchema } from '../contracts/agent.schemas';
import type { AgentBackendGet } from './agent-production-read.ports';

/** Host-supplied authenticated origins and credential provider. No environment
 * defaults, redirects, credential logging or requests during construction. */
export function createAgentBackendGet(options: {
  origins: { order: string; fleet: string };
  authorization: (service: 'order' | 'fleet') => Promise<string>;
  timeoutMs: number;
  fetch?: typeof fetch;
}): AgentBackendGet {
  if (
    !Number.isInteger(options.timeoutMs) ||
    options.timeoutMs < 1 ||
    options.timeoutMs > 3000
  )
    throw new Error('AGENT_HTTP_TIMEOUT_INVALID');
  const origins = Object.fromEntries(
    Object.entries(options.origins).map(([service, value]) => {
      const url = new URL(value);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        throw new Error('AGENT_HTTP_ORIGIN_INVALID');
      return [service, url.origin];
    }),
  ) as { order: string; fleet: string };
  const request = options.fetch ?? fetch;
  return async (service, path) => {
    const match = /^\/api\/v1\/(orders|drivers|vehicles)\/([^/]+)$/.exec(path);
    if (!match || (service === 'order') !== (match[1] === 'orders'))
      throw new Error('AGENT_HTTP_PATH_INVALID');
    UuidSchema.parse(match[2]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const authorization = await Promise.race([
        options.authorization(service),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener(
            'abort',
            () => reject(new Error('AGENT_HTTP_TIMEOUT')),
            { once: true },
          ),
        ),
      ]);
      if (!/^Bearer [A-Za-z0-9._~-]+$/.test(authorization))
        throw new Error('AGENT_HTTP_AUTH_INVALID');
      const response = await request(`${origins[service]}${path}`, {
        method: 'GET',
        headers: { Authorization: authorization, Accept: 'application/json' },
        redirect: 'error',
        signal: controller.signal,
      });
      if (
        !response.ok ||
        !response.headers.get('content-type')?.includes('application/json') ||
        !response.body
      )
        throw new Error('AGENT_HTTP_READ_FAILED');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > 262144) throw new Error('AGENT_HTTP_RESPONSE_TOO_LARGE');
          chunks.push(next.value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      } finally {
        await reader.cancel();
      }
    } catch {
      throw new Error('AGENT_HTTP_READ_FAILED');
    } finally {
      controller.abort();
      clearTimeout(timer);
    }
  };
}
