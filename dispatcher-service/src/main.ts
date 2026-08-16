import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as dotenv from 'dotenv';
dotenv.config();

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Enable HTTP CORS
  app.enableCors();

  // Configure Swagger OpenAPI Documentation
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Vector Dispatcher Service API')
    .setDescription('Dispatcher Orchestrator & Auto-Dispatch VRP Optimization API')
    .setVersion('1.0.0')
    .addTag('Dispatch & Manifests')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('swagger', app, document);
  SwaggerModule.setup('api-docs', app, document);

  // Connect RabbitMQ Microservice
  const host = process.env.RABBITMQ_HOST || 'localhost';
  const port = process.env.RABBITMQ_PORT || '5672';
  const user = process.env.RABBITMQ_USERNAME || 'admin';
  const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
  const rmqUrl = `amqp://${user}:${pass}@${host}:${port}`;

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
  const serverPort = process.env.PORT ?? 8086;
  await app.listen(serverPort);
  console.log(`[Dispatcher] Service started on port ${serverPort}`);
  console.log(`[Dispatcher] Swagger UI available at http://localhost:${serverPort}/swagger`);
}
bootstrap();
