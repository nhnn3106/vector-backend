import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

@Injectable()
export class ProxyMiddleware implements NestMiddleware {
  private readonly iamServiceUrl = process.env.IAM_SERVICE_URL || 'http://localhost:8081';
  private readonly fleetServiceUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';

  private readonly iamProxy = createProxyMiddleware({
    target: this.iamServiceUrl,
    changeOrigin: true,
  });

  private readonly fleetProxy = createProxyMiddleware({
    target: this.fleetServiceUrl,
    changeOrigin: true,
  });

  use(req: Request, res: Response, next: NextFunction) {
    if (req.url.startsWith('/v1/auth')) {
      return this.iamProxy(req, res, next);
    }
    if (req.url.startsWith('/api/v1')) {
      return this.fleetProxy(req, res, next);
    }
    next();
  }
}
