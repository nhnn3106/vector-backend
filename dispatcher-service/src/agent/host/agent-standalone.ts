import { NestFactory } from '@nestjs/core';
import { AgentModule } from './agent.module';
/** Operator-invoked isolated test host. Never imports AppModule, dotenv, business
 * writers or schedulers. Environment must be supplied by an approved secret source.
 * Importing this file has no startup effect; executing it requires activation approval.
 */
export async function bootstrapAgentHost() {
  const port = Number(process.env.PORT ?? 18086);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('AGENT_HTTP_PORT_INVALID');
  const app = await NestFactory.create(AgentModule);
  app.enableShutdownHooks();
  try {
    await app.listen(port, '127.0.0.1');
  } catch {
    await app.close();
    throw new Error('AGENT_HTTP_START_FAILED');
  }
  return app;
}
if (require.main === module)
  void bootstrapAgentHost().catch(() => {
    console.error('AGENT_HOST_BOOTSTRAP_FAILED');
    process.exitCode = 1;
  });
