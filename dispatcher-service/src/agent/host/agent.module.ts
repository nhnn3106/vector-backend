import { Module } from '@nestjs/common';
import { AgentReadAuthGuard } from './agent-read-auth.guard';
import { AgentController } from './agent.controller';
import {
  AgentHostService,
  AGENT_HOST_DEPENDENCIES,
  type AgentHostDependencies,
} from './agent-host.service';
import { readAgentHostSettings } from './agent-host.config';
import { openAgentHostSession } from './agent-host.connections';
@Module({
  exports: [AgentHostService],
  controllers: [AgentController],
  providers: [
    AgentReadAuthGuard,
    AgentHostService,
    {
      provide: AGENT_HOST_DEPENDENCIES,
      useFactory: (): AgentHostDependencies => ({
        settings: () => readAgentHostSettings(process.env),
        open: openAgentHostSession,
      }),
    },
  ],
})
export class AgentModule {}
