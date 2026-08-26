import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ProxyMiddleware } from './middleware/proxy.middleware';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.enableCors();
  const port = process.env.SERVER_PORT || 8080;
  const proxyMiddleware = app.get(ProxyMiddleware);
  const server = app.getHttpServer();

  server.on('upgrade', (req, socket, head) => {
    if (!proxyMiddleware.upgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  await app.listen(port, '0.0.0.0');
  console.log(`API Gateway is running on port ${port}`);
}
bootstrap();
