import { UuidSchema } from '../contracts/agent.schemas';
import type { AgentSimulationHttp } from './agent-vrp.simulation';

/** Allowlisted calculation POSTs and authenticated GETs only. No arbitrary URLs. */
export function createAgentSimulationHttp(options: {
  origins: { order: string; fleet: string; location: string; routing: string };
  accessToken: string;
  internalApiKey: string;
  readTimeoutMs: number;
  simulationTimeoutMs: number;
  fetch?: typeof fetch;
}): AgentSimulationHttp {
  const origins = Object.fromEntries(
    Object.entries(options.origins).map(([service, raw]) => {
      const url = new URL(raw);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      )
        throw new Error('AGENT_SIMULATION_ORIGIN_INVALID');
      return [service, url.origin];
    }),
  );
  if (
    !options.internalApiKey ||
    !/^[A-Za-z0-9._~-]+$/.test(options.accessToken) ||
    !Number.isInteger(options.readTimeoutMs) ||
    options.readTimeoutMs < 1 ||
    options.readTimeoutMs > 3000 ||
    !Number.isInteger(options.simulationTimeoutMs) ||
    options.simulationTimeoutMs < 1 ||
    options.simulationTimeoutMs > 10000
  )
    throw new Error('AGENT_SIMULATION_CONFIG_INVALID');
  const request = options.fetch ?? fetch;
  const call = async (
    service: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      body === undefined ? options.readTimeoutMs : options.simulationTimeoutMs,
    );
    try {
      const response = await request(`${origins[service]}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${options.accessToken}`,
          'X-Internal-Api-Key': options.internalApiKey,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get('content-type')?.includes('application/json')
      )
        throw new Error();
      const reader = response.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > 262144) throw new Error();
          chunks.push(next.value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
      } finally {
        await reader.cancel();
      }
    } catch {
      throw new Error(
        controller.signal.aborted
          ? 'DEPENDENCY_TIMEOUT'
          : 'DEPENDENCY_UNAVAILABLE',
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  return {
    get: async (service, path) => {
      const pattern =
        service === 'order'
          ? /^\/api\/v1\/orders\/([^/]+)$/
          : service === 'location'
            ? /^\/api\/v1\/locations\/internal\/drivers\/([^/]+)$/
            : /^\/api\/v1\/(?:drivers|vehicles)(?:\/([^/]+))?$/;
      const match = pattern.exec(path);
      if (!match) throw new Error('AGENT_SIMULATION_PATH_INVALID');
      if (match[1]) UuidSchema.parse(match[1]);
      return call(service, path);
    },
    post: async (path, body) => {
      if (
        ![
          '/api/v1/routing/optimize-vrp',
          '/api/v1/routing/check-packing',
        ].includes(path)
      )
        throw new Error('AGENT_SIMULATION_PATH_INVALID');
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 49152)
        throw new Error('AGENT_SIMULATION_INPUT_TOO_LARGE');
      return call('routing', path, body);
    },
  };
}
