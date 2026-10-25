import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AgentHostSettings } from './agent-host.config';
import type { AgentHostSession } from './agent-host.connections';

export const AGENT_HOST_DEPENDENCIES = Symbol('AGENT_HOST_DEPENDENCIES');
export interface AgentHostDependencies {
  settings(): AgentHostSettings | null;
  open(
    settings: AgentHostSettings,
    report: (code: string) => void,
  ): Promise<AgentHostSession>;
}
@Injectable()
export class AgentHostService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AgentHostService.name);
  private session?: AgentHostSession;
  private settings?: AgentHostSettings;
  private retry?: ReturnType<typeof setTimeout>;
  private attempt?: Promise<void>;
  private retiring?: Promise<void>;
  private shutdown = false;
  private failedDuringOpen = false;
  private code = 'AGENT_DISABLED';
  constructor(
    @Inject(AGENT_HOST_DEPENDENCIES)
    private readonly dependencies: AgentHostDependencies,
  ) {}
  onModuleInit() {
    void this.start();
  }
  status() {
    return { available: this.code === 'AGENT_READY', code: this.code };
  }
  async start() {
    if (this.shutdown || this.attempt || this.session || this.retiring) return;
    try {
      this.settings = this.dependencies.settings() ?? undefined;
    } catch {
      this.code = 'AGENT_HOST_CONFIG_INVALID';
      this.logger.warn(this.code);
      return;
    }
    if (!this.settings) {
      this.code = 'AGENT_DISABLED';
      return;
    }
    this.code = 'AGENT_STARTING';
    this.failedDuringOpen = false;
    this.attempt = this.connect();
    try {
      await this.attempt;
    } finally {
      this.attempt = undefined;
    }
  }
  private async connect() {
    try {
      const next = await this.dependencies.open(this.settings!, (code) =>
        this.report(code),
      );
      if (this.shutdown || this.failedDuringOpen) {
        await next.close();
        if (!this.shutdown) this.schedule();
        return;
      }
      this.session = next;
      this.code = 'AGENT_READY';
    } catch (error) {
      if (!this.shutdown) {
        this.code =
          error instanceof Error &&
          error.message === 'AGENT_HOST_CLEANUP_FAILED'
            ? 'AGENT_HOST_CLEANUP_FAILED'
            : 'AGENT_UNAVAILABLE';
        this.logger.warn(this.code);
        if (this.code !== 'AGENT_HOST_CLEANUP_FAILED') this.schedule();
      }
    }
  }
  private schedule() {
    if (this.shutdown || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.start();
    }, 5000);
    this.retry.unref();
  }
  private report(code: string) {
    // Codes only: connection exceptions can contain credentials and raw SQL.
    this.logger.warn(code);
    if (code !== 'AGENT_BROKER_UNAVAILABLE') return;
    this.code = 'AGENT_UNAVAILABLE';
    this.failedDuringOpen = true;
    const session = this.session;
    this.session = undefined;
    if (session) {
      this.retiring = this.retire(session);
      void this.retiring.finally(() => {
        this.retiring = undefined;
      });
    }
  }
  private async retire(session: AgentHostSession) {
    try {
      await session.close();
    } catch {
      this.logger.warn('AGENT_CONNECTION_CLEANUP_FAILED');
      this.code = 'AGENT_HOST_CLEANUP_FAILED';
      return;
    }
    if (!this.shutdown) this.schedule();
  }
  private reader() {
    if (!this.session || this.code !== 'AGENT_READY')
      throw new ServiceUnavailableException({
        code: this.code,
        message: 'Dispatcher Agent is unavailable.',
      });
    return this.session.reader;
  }
  async recent(limit: number) {
    try {
      return await this.reader().recent(limit);
    } catch (error) {
      this.readFailure(error);
    }
  }
  async approval(decisionId: string) {
    try {
      return await this.reader().approval(decisionId);
    } catch (error) {
      this.readFailure(error);
    }
  }
  /** Non-secret server-side binding; never accept a producer identity from a caller. */
  approvalTarget() {
    this.reader();
    const settings = this.settings!;
    return {
      host: settings.producer.host,
      port: settings.producer.port,
      database: settings.producer.database,
      origins: {
        ...settings.origins,
        location: settings.simulation?.locationOrigin,
        routing: settings.simulation?.routingOrigin,
      },
    };
  }
  async read(caseId: string) {
    try {
      return await this.reader().read(caseId);
    } catch (error) {
      this.readFailure(error);
    }
  }
  async byEpisode(episodeKey: string) {
    try {
      return await this.reader().byEpisode(episodeKey);
    } catch (error) {
      this.readFailure(error);
    }
  }
  async byManifest(id: string) {
    try {
      return await this.reader().byManifest(id);
    } catch (error) {
      this.readFailure(error);
    }
  }
  private readFailure(error: unknown): never {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new ServiceUnavailableException({
      code: 'AGENT_STORAGE_UNAVAILABLE',
      message: 'Agent results cannot be read.',
    });
  }
  async onModuleDestroy() {
    this.shutdown = true;
    this.code = 'AGENT_STOPPING';
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    if (this.attempt) await this.attempt;
    if (this.retiring) await this.retiring;
    const session = this.session;
    this.session = undefined;
    if (session) await session.close();
    this.code = 'AGENT_DISABLED';
  }
}
