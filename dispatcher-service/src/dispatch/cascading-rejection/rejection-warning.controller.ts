import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Logger,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { DispatcherAuthGuard } from '../dispatcher-auth.guard';
import {
  RejectionWarningQuerySchema,
  RejectionWarningReader,
  type RejectionWarningView,
} from './rejection-warning.reader';

@ApiTags('Dispatch')
@ApiBearerAuth()
@Controller('api/v1/dispatch')
@UseGuards(DispatcherAuthGuard)
export class RejectionWarningController {
  private readonly logger = new Logger(RejectionWarningController.name);
  private readonly reader: RejectionWarningReader;

  constructor(dataSource: DataSource) {
    this.reader = new RejectionWarningReader(dataSource);
  }

  @Get('rejection-warnings')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Repeated driver rejection warnings',
    description:
      'Newest first. Counts and lifecycle are current projections; the threshold snapshot is the stored evidence. Driver notes are self-reports.',
  })
  @ApiResponse({ status: 200, description: 'Warnings.' })
  @ApiResponse({ status: 400, description: 'Invalid query.' })
  @ApiResponse({ status: 503, description: 'Warning storage unavailable.' })
  async list(
    @Query() query: unknown,
  ): Promise<{ data: RejectionWarningView[] }> {
    const parsed = RejectionWarningQuerySchema.safeParse(query ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    try {
      return { data: await this.reader.list(parsed.data) };
    } catch (error) {
      // Sanitized: no SQL text or driver notes leave the service or reach logs.
      this.logger.error(
        `Rejection warning read failed: ${(error as { code?: string })?.code ?? 'UNKNOWN'}`,
      );
      throw new ServiceUnavailableException({
        code: 'REJECTION_WARNINGS_UNAVAILABLE',
        message: 'Rejection warnings are temporarily unavailable.',
      });
    }
  }
}
