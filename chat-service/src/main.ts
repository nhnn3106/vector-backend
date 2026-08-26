import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // Optional: configure CORS if needed
  app.enableCors();
  await app.listen(process.env.PORT || 8089);
  console.log(`Chat Service is running on port ${process.env.PORT || 8089}`);
}
bootstrap();
