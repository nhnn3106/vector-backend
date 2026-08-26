import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

@Injectable()
export class ProxyMiddleware implements NestMiddleware {
  private readonly iamServiceUrl = process.env.IAM_SERVICE_URL || 'http://localhost:8081';
  private readonly fleetServiceUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
  private readonly storageServiceUrl = process.env.STORAGE_SERVICE_URL || 'http://localhost:8088';
  private readonly orderServiceUrl = process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
  private readonly locationServiceUrl = process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
  private readonly dispatcherServiceUrl = process.env.DISPATCHER_SERVICE_URL || 'http://localhost:8086';
  private readonly aiRoutingServiceUrl = process.env.AI_ROUTING_SERVICE_URL || 'http://localhost:8087';
  private readonly paymentServiceUrl = process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';
  private readonly chatServiceUrl = process.env.CHAT_SERVICE_URL || 'http://localhost:8089';

  private readonly iamProxy = createProxyMiddleware({
    target: this.iamServiceUrl,
    changeOrigin: true,
  });

  private readonly fleetProxy = createProxyMiddleware({
    target: this.fleetServiceUrl,
    changeOrigin: true,
  });

  private readonly storageProxy = createProxyMiddleware({
    target: this.storageServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api/v1': '/v1',
    },
  });

  private readonly orderProxy = createProxyMiddleware({
    target: this.orderServiceUrl,
    changeOrigin: true,
  });

  private readonly locationProxy = createProxyMiddleware({
    target: this.locationServiceUrl,
    changeOrigin: true,
    ws: true,
  });

  private readonly dispatcherProxy = createProxyMiddleware({
    target: this.dispatcherServiceUrl,
    changeOrigin: true,
  });

  private readonly aiRoutingProxy = createProxyMiddleware({
    target: this.aiRoutingServiceUrl,
    changeOrigin: true,
  });

  private readonly paymentProxy = createProxyMiddleware({
    target: this.paymentServiceUrl,
    changeOrigin: true,
  });

  private readonly chatProxy = createProxyMiddleware({
    target: this.chatServiceUrl,
    changeOrigin: true,
    ws: true,
  });

  use(req: Request, res: Response, next: NextFunction) {
    console.log(`[API Gateway] Incoming: ${req.method} ${req.originalUrl} (url: ${req.url})`);
    
    // Restore req.url to originalUrl so that the proxy forwards the complete path
    req.url = req.originalUrl;
    console.log(`[API Gateway] Body:`, req.body);

    if (req.originalUrl.includes('/chat') || req.originalUrl.includes('/chat-socket.io')) {
      console.log(`[API Gateway] Routing to Chat Service: ${this.chatServiceUrl}`);
      return this.chatProxy(req, res, next);
    }
    if (req.originalUrl.includes('/socket.io')) {
      console.log(`[API Gateway] Routing to Location Service: ${this.locationServiceUrl}`);
      return this.locationProxy(req, res, next);
    }
    if (req.originalUrl.includes('/upload')) {
      console.log(`[API Gateway] Routing to Storage Service: ${this.storageServiceUrl}`);
      return this.storageProxy(req, res, next);
    }
    if (req.originalUrl.includes('/orders')) {
      console.log(`[API Gateway] Routing to Order Service: ${this.orderServiceUrl}`);
      return this.orderProxy(req, res, next);
    }
    if (req.originalUrl.includes('/dispatch') || req.originalUrl.includes('/manifests') || req.originalUrl.includes('/addon-offers')) {
      console.log(`[API Gateway] Routing to Dispatcher Service: ${this.dispatcherServiceUrl}`);
      return this.dispatcherProxy(req, res, next);
    }
    if (req.originalUrl.includes('/routing')) {
      console.log(`[API Gateway] Routing to AI Routing Service: ${this.aiRoutingServiceUrl}`);
      return this.aiRoutingProxy(req, res, next);
    }
    if (req.originalUrl.includes('/auth') || req.originalUrl.includes('/admin/kyc')) {
      console.log(`[API Gateway] Routing to IAM Service: ${this.iamServiceUrl}`);
      return this.iamProxy(req, res, next);
    }
    if (
      req.originalUrl.includes('/wallets') ||
      req.originalUrl.includes('/payments') ||
      req.originalUrl.includes('/sepay')
    ) {
      console.log(`[API Gateway] Routing to Payment Service: ${this.paymentServiceUrl}`);
      return this.paymentProxy(req, res, next);
    }
    if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/v1')) {
      console.log(`[API Gateway] Routing to Fleet Service: ${this.fleetServiceUrl}`);
      return this.fleetProxy(req, res, next);
    }
    next();
  }
}
