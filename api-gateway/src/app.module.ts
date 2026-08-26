import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthMiddleware } from './middleware/auth.middleware';
import { ProxyMiddleware } from './middleware/proxy.middleware';

@Module({
  imports: [],
  controllers: [AppController],
  providers: [AppService, AuthMiddleware, ProxyMiddleware],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Thứ tự tham số là thứ tự chạy: xác thực trước, proxy sau.
    consumer
      .apply(AuthMiddleware, ProxyMiddleware)
      .forRoutes('*');
  }
}
