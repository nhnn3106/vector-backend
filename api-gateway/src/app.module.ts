import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthMiddleware } from './middleware/auth.middleware';
import { ProxyMiddleware } from './middleware/proxy.middleware';
import { AdminLogsController } from './admin-logs/admin-logs.controller';
import { AdminLogsService } from './admin-logs/admin-logs.service';
import { DockerLogsClient } from './admin-logs/docker-logs.client';

@Module({
  imports: [],
  controllers: [AppController, AdminLogsController],
  providers: [AppService, AuthMiddleware, ProxyMiddleware, AdminLogsService, DockerLogsClient],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Thứ tự tham số là thứ tự chạy: xác thực trước, proxy sau.
    consumer
      .apply(AuthMiddleware, ProxyMiddleware)
      .forRoutes('*');
  }
}
