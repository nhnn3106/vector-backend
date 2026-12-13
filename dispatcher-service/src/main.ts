import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as dotenv from 'dotenv';
dotenv.config();

import { IoAdapter } from '@nestjs/platform-socket.io';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  // Enable HTTP CORS
  app.enableCors();
  app.useWebSocketAdapter(new IoAdapter(app));

  // Configure Swagger OpenAPI Documentation
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Vector Dispatcher Service API')
    .setDescription(
      'Dispatcher Orchestrator & Auto-Dispatch VRP Optimization API',
    )
    .setVersion('1.0.0')
    .addTag('Dispatch & Manifests')
    .addBearerAuth()
    .build();

  if (process.env.SWAGGER_ENABLED === 'true') {
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('swagger', app, document, {
      swaggerOptions: {
        urls: [
          { name: 'Dispatcher status', url: '/swagger-json' },
          { name: 'Storage evidence', url: '/dev/storage/v3/api-docs' },
        ],
      },
    });
    SwaggerModule.setup('api-docs', app, document);
  }

  // Connect RabbitMQ Microservice
  const host = process.env.RABBITMQ_HOST || 'localhost';
  const port = process.env.RABBITMQ_PORT || '5672';
  const user = process.env.RABBITMQ_USERNAME || 'admin';
  const pass = process.env.RABBITMQ_PASSWORD || 'rabbit123';
  const rmqUrl =
    process.env.RABBITMQ_URL || `amqp://${user}:${pass}@${host}:${port}`;

  const createRmqMicroservice = (queueName: string, pattern: string) => {
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.RMQ,
      options: {
        urls: [rmqUrl],
        queue: queueName,
        queueOptions: {
          durable: true,
        },
        deserializer: {
          deserialize: (value: any) => {
            let data = value;
            if (value && value.data && !value.pattern) {
              try {
                data =
                  typeof value.data === 'string'
                    ? JSON.parse(value.data)
                    : value.data;
              } catch {
                data = value.data;
              }
            }
            console.log(
              `[Dispatcher Deserializer] Queue ${queueName} mapped to pattern: ${pattern}`,
            );
            return { pattern, data };
          },
        },
      },
    });
  };

  createRmqMicroservice(
    'dispatcher.incident_reported.queue',
    'incident.reported',
  );
  createRmqMicroservice('dispatcher.order_created.queue', 'order.created');
  createRmqMicroservice(
    'dispatcher.order_goods_paid.queue',
    'order.goods-paid.changed',
  );
  createRmqMicroservice(
    'dispatcher.order_cancellation.queue',
    'order.cancellation.requested',
  );
  createRmqMicroservice(
    'dispatcher.enterprise_created.queue',
    'enterprise.created',
  );
  createRmqMicroservice(
    'dispatcher.user_business_verified.queue',
    'user.business.verified',
  );
  createRmqMicroservice(
    'dispatcher.driver_status_changed.queue',
    'driver.status.changed',
  );
  createRmqMicroservice(
    'dispatcher.driver_location_recovered.queue',
    'driver.location.recovered',
  );
  createRmqMicroservice(
    'dispatcher.accident_check_required.queue',
    'accident.check_required',
  );
  createRmqMicroservice(
    'dispatcher.accident_confirmed.queue',
    'accident.confirmed',
  );

  const serverPort = process.env.PORT ?? 8086;
  await app.listen(serverPort);
  console.log(`[Dispatcher] HTTP Service started on port ${serverPort}`);
  if (process.env.SWAGGER_ENABLED === 'true')
    console.log('[Dispatcher] Development Swagger UI available at /swagger');

  try {
    await app.startAllMicroservices();
    console.log('[Dispatcher] Connected to RabbitMQ microservices');
  } catch (rmqErr: any) {
    console.warn(
      `[Dispatcher] RabbitMQ connection deferred: ${rmqErr.message}. HTTP service running.`,
    );
  }
}
bootstrap();
