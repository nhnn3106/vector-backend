import {
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DispatcherAuthGuard,
  type AuthenticatedDispatcherRequest,
} from '../../dispatch/dispatcher-auth.guard';
import { UuidSchema } from '../contracts/agent.schemas';
/** Reuses signed JWT/RBAC verification. Malformed principals fail closed on the
 * Agent surface without changing the existing business guard. */
@Injectable()
export class AgentReadAuthGuard extends DispatcherAuthGuard {
  canActivate(context: ExecutionContext): boolean {
    try {
      const allowed = super.canActivate(context);
      UuidSchema.parse(
        context.switchToHttp().getRequest<AuthenticatedDispatcherRequest>()
          .dispatcher.userId,
      );
      return allowed;
    } catch (error) {
      if (error instanceof ForbiddenException)
        throw new ForbiddenException({
          code: 'AGENT_FORBIDDEN',
          message: 'Agent results require SUPER_ADMIN or DISPATCHER.',
        });
      throw new UnauthorizedException({
        code: 'AGENT_UNAUTHORIZED',
        message: 'A valid Bearer access token is required.',
      });
    }
  }
}
