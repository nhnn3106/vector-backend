import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
  Header,
} from '@nestjs/common';
import { AgentReadAuthGuard } from './agent-read-auth.guard';
import { AgentHostService } from './agent-host.service';
import { CASCADING_EPISODE_KEY_PATTERN } from './agent-case.reader';

@Controller('api/v1/agent')
@UseGuards(AgentReadAuthGuard)
export class AgentController {
  constructor(private readonly host: AgentHostService) {}
  @Get('status')
  @Header('Cache-Control', 'no-store')
  status() {
    return this.host.status();
  }
  @Get('cases')
  @Header('Cache-Control', 'no-store')
  async recent(@Query('limit') input?: string) {
    if (input !== undefined && !/^(?:[1-9]|10)$/.test(input))
      throw new BadRequestException({
        code: 'AGENT_READ_LIMIT_INVALID',
        message: 'limit must be an integer from 1 to 10.',
      });
    return {
      data: await this.host.recent(input === undefined ? 5 : Number(input)),
    };
  }
  @Get('cases/by-manifest/:manifestId')
  @Header('Cache-Control', 'no-store')
  async byManifest(@Param('manifestId', new ParseUUIDPipe()) id: string) {
    const data = await this.host.byManifest(id);
    if (!data)
      throw new NotFoundException({
        code: 'AGENT_CASE_NOT_FOUND',
        message: 'Agent case not found.',
      });
    return { data };
  }
  @Get('cases/by-episode/:episodeKey')
  @Header('Cache-Control', 'no-store')
  async byEpisode(@Param('episodeKey') key: string) {
    if (!CASCADING_EPISODE_KEY_PATTERN.test(key))
      throw new BadRequestException({
        code: 'AGENT_EPISODE_KEY_INVALID',
        message: 'episodeKey must be cascading-rejection:<lowercase UUID>.',
      });
    const data = await this.host.byEpisode(key);
    if (!data)
      throw new NotFoundException({
        code: 'AGENT_CASE_NOT_FOUND',
        message: 'Agent case not found.',
      });
    return { data };
  }
  @Get('cases/:caseId')
  @Header('Cache-Control', 'no-store')
  async read(@Param('caseId', new ParseUUIDPipe()) id: string) {
    const data = await this.host.read(id);
    if (!data)
      throw new NotFoundException({
        code: 'AGENT_CASE_NOT_FOUND',
        message: 'Agent case not found.',
      });
    return { data };
  }
}
