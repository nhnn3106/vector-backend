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
          // If it's already a NestJS formatted message
          if (value && value.pattern && value.data) {
            return value;
          }
          
          let pattern = 'unknown';
          let data = value;

          // Infer pattern based on payload structure from Spring Boot / other services
          if (value && value.orderId && value.orderCode) {
            pattern = 'order.created';
          } else if (value && value.enterpriseId && value.companyLegalName) {
            pattern = 'enterprise.created';
          } else if (value && value.enterpriseId && value.verifyStatus) {
            pattern = 'user.business.verified';
          } else if (value && value.fields && value.fields.routingKey) {
            pattern = value.fields.routingKey;
          }
          
          // Handle case where payload is wrapped in 'data' but not standard NestJS format
          if (value && value.data && !value.pattern) {
             try {
                data = typeof value.data === 'string' ? JSON.parse(value.data) : value.data;
             } catch {
                data = value.data;
             }
          }

          console.log(`[Dispatcher Deserializer] Inferred pattern: ${pattern}`);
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
