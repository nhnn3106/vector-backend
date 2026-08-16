import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import * as dotenv from 'dotenv';
dotenv.config();

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  
  // Enable HTTP CORS if needed
  app.enableCors();

  // Connect RabbitMQ Microservice
  const rmqUrl = `amqp://${process.env.RABBITMQ_USERNAME}:${process.env.RABBITMQ_PASSWORD}@${process.env.RABBITMQ_HOST}:${process.env.RABBITMQ_PORT}`;
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.RMQ,
    options: {
      urls: [rmqUrl],
      queue: 'dispatcher.order.queue',
      queueOptions: {
        durable: true,
      },
      deserializer: {
        deserialize: (value: any, options?: Record<string, any>) => {
          let data;
          try {
            data = JSON.parse(value.data.toString());
          } catch {
            data = value.data?.toString();
          }
          // Read routing key from amqplib properties. If missing, fallback to 'unknown'
          const pattern = value.fields?.routingKey || 'unknown';
          return { pattern, data };
        },
      },
    },
  });
  await app.startAllMicroservices();
  await app.listen(process.env.PORT ?? 8086);
  console.log(`Dispatcher service started on port ${process.env.PORT ?? 8086}`);
}
bootstrap();
