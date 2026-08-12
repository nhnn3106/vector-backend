import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { createProxyMiddleware, fixRequestBody } from 'http-proxy-middleware';

@Injectable()
export class ProxyMiddleware implements NestMiddleware {
  private readonly iamServiceUrl = process.env.IAM_SERVICE_URL || 'http://localhost:8081';
  private readonly fleetServiceUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
  private readonly storageServiceUrl = process.env.STORAGE_SERVICE_URL || 'http://localhost:8088';

  private readonly iamProxy = createProxyMiddleware({
    target: this.iamServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api': '',
    },
    on: {
      proxyReq: fixRequestBody,
    }
  });

  private readonly fleetProxy = createProxyMiddleware({
    target: this.fleetServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api': '',
    },
    on: {
      proxyReq: fixRequestBody,
    }
  });

  private readonly storageProxy = createProxyMiddleware({
    target: this.storageServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api': '',
    },
    on: {
      proxyReq: fixRequestBody,
    }
  });

  use(req: Request, res: Response, next: NextFunction) {
    console.log(`[API Gateway] Incoming: ${req.method} ${req.originalUrl} (url: ${req.url})`);
    
    // Restore req.url to originalUrl so that the proxy forwards the complete path
    req.url = req.originalUrl;

    if (req.originalUrl.includes('/auth')) {
      console.log(`[API Gateway] Routing to IAM Service: ${this.iamServiceUrl}`);
      return this.iamProxy(req, res, next);
    }
    if (req.originalUrl.includes('/upload')) {
      console.log(`[API Gateway] Routing to Storage Service: ${this.storageServiceUrl}`);
      return this.storageProxy(req, res, next);
    }
    if (req.originalUrl.startsWith('/api') || req.originalUrl.startsWith('/v1')) {
      console.log(`[API Gateway] Routing to Fleet Service: ${this.fleetServiceUrl}`);
      return this.fleetProxy(req, res, next);
    }
    next();
  }
}
