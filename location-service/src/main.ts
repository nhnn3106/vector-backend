import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors();
  const port = process.env.SERVER_PORT || process.env.PORT || 8085;
  await app.listen(port, '0.0.0.0');
}
bootstrap();
