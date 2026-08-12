import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.enableCors();
  const port = process.env.SERVER_PORT || 8080;
  await app.listen(port);
  console.log(`API Gateway is running on port ${port}`);
}
bootstrap();
