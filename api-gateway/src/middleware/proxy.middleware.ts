import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { createProxyMiddleware, type Options, type RequestHandler } from 'http-proxy-middleware';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

type UpgradeableProxy = {
  (req: Request, res: Response, next: NextFunction): void;
  upgrade(req: IncomingMessage, socket: Socket, head: Buffer): void;
};

/**
 * Cửa ngõ là ranh giới CORS duy nhất (`app.enableCors()` trong main.ts trả lời
 * preflight và gắn header CORS cho trình duyệt). Dịch vụ phía sau không phải
 * trang web gọi thẳng, nên bỏ header `Origin` khi chuyển tiếp HTTP: nếu không,
 * dịch vụ Spring có danh sách CORS riêng (fleet-service chỉ cho localhost) sẽ
 * chặn mọi lệnh ghi từ web admin trên Vercel bằng "403 Invalid CORS request" -
 * admin không chuyển được sự cố sang đã xử lý, tài xế kẹt INCIDENT mãi.
 * Chỉ dùng cho proxy HTTP: proxy socket.io giữ `Origin` vì kết nối WebSocket
 * đi qua `upgrade()`, không qua hook `proxyReq` này.
 */
export function stripOriginHeader(proxyReq: { removeHeader(name: string): void }): void {
  proxyReq.removeHeader('origin');
}

function createRestProxy(options: Options<Request, Response>): RequestHandler<Request, Response> {
  const forwardedProxyReq = options.on?.proxyReq;
  return createProxyMiddleware<Request, Response>({
    ...options,
    on: {
      ...options.on,
      proxyReq: (proxyReq, req, res, proxyOptions) => {
        stripOriginHeader(proxyReq);
        forwardedProxyReq?.(proxyReq, req, res, proxyOptions);
      },
    },
  });
}

@Injectable()
export class ProxyMiddleware implements NestMiddleware {
  private readonly iamServiceUrl = process.env.IAM_SERVICE_URL || 'http://localhost:8081';
  private readonly fleetServiceUrl = process.env.FLEET_SERVICE_URL || 'http://localhost:8082';
  private readonly storageServiceUrl = process.env.STORAGE_SERVICE_URL || 'http://localhost:8088';
  private readonly orderServiceUrl = process.env.ORDER_SERVICE_URL || 'http://localhost:8083';
  private readonly locationServiceUrl = process.env.LOCATION_SERVICE_URL || 'http://localhost:8085';
  private readonly dispatcherServiceUrl = process.env.DISPATCHER_SERVICE_URL || 'http://localhost:8086';
  private readonly dispatcherAgentServiceUrl = process.env.DISPATCHER_AGENT_SERVICE_URL || this.dispatcherServiceUrl;
  private readonly dispatcherAgentApprovalServiceUrl = process.env.DISPATCHER_AGENT_APPROVAL_SERVICE_URL || this.dispatcherServiceUrl;
  private readonly aiRoutingServiceUrl = process.env.AI_ROUTING_SERVICE_URL || 'http://localhost:8087';
  private readonly paymentServiceUrl = process.env.PAYMENT_SERVICE_URL || 'http://localhost:8084';
  private readonly chatServiceUrl = process.env.CHAT_SERVICE_URL || 'http://localhost:8089';
  private readonly notificationServiceUrl = process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:8090';

  /**
   * IAM khai báo `/v1/auth`, `/v1/admin/kyc`, `/v1/admin/users` và `/v1/enterprises`, không có tiền tố `/api`.
   * Client dùng `/api/...` cho mọi lời gọi cùng gốc, nên cửa ngõ phải cắt
   * tiền tố đó đúng như `storageProxy` đang làm — nếu không `/api/v1/auth/*`
   * và `/api/v1/admin/kyc/*` đều rơi vào 404 của IAM.
   */
  private readonly iamProxy = createRestProxy({
    target: this.iamServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api/v1': '/v1',
    },
  });

  private readonly fleetProxy = createRestProxy({
    target: this.fleetServiceUrl,
    changeOrigin: true,
  });

  private readonly storageProxy = createRestProxy({
    target: this.storageServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/api/v1': '/v1',
    },
  });

  private readonly orderProxy = createRestProxy({
    target: this.orderServiceUrl,
    changeOrigin: true,
  });

  private readonly locationProxy = createRestProxy({
    target: this.locationServiceUrl,
    changeOrigin: true,
  });

  // Note: no `ws: true` here — http-proxy-middleware's `ws: true` makes a
  // proxy auto-subscribe to the server's 'upgrade' event on its first plain
  // HTTP request, with no path filter, so it then hijacks EVERY upgrade on
  // the server (not just its own path), racing the other socket proxies and
  // corrupting handshakes. Upgrades are routed explicitly via
  // ProxyMiddleware.upgrade()/getUpgradeProxy() below instead.
  private readonly locationSocketProxy = createProxyMiddleware({
    target: this.locationServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/location/socket\\.io': '/socket.io',
    },
  }) as UpgradeableProxy;

  private readonly legacyLocationSocketProxy = createProxyMiddleware({
    target: this.locationServiceUrl,
    changeOrigin: true,
  }) as UpgradeableProxy;

  private readonly dispatcherProxy = createRestProxy({
    target: this.dispatcherServiceUrl,
    changeOrigin: true,
  });
  private readonly dispatcherAgentProxy = createRestProxy({
    target: this.dispatcherAgentServiceUrl,
    changeOrigin: true,
  });
  private readonly dispatcherAgentApprovalProxy = createRestProxy({
    target: this.dispatcherAgentApprovalServiceUrl,
    changeOrigin: true,
  });

  private readonly storageDocsProxy = createRestProxy({
    target: this.storageServiceUrl,
    changeOrigin: true,
    pathRewrite: { '^/dev/storage': '' },
  });

  private readonly dispatcherSocketProxy = createProxyMiddleware({
    target: this.dispatcherServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      '^/dispatch/socket\\.io': '/socket.io',
    },
  }) as UpgradeableProxy;

  private readonly aiRoutingProxy = createRestProxy({
    target: this.aiRoutingServiceUrl,
    changeOrigin: true,
  });

  private readonly paymentProxy = createRestProxy({
    target: this.paymentServiceUrl,
    changeOrigin: true,
  });

  private readonly chatSocketProxy = createProxyMiddleware({
    target: this.chatServiceUrl,
    changeOrigin: true,
  }) as UpgradeableProxy;

  private readonly chatProxy = createRestProxy({
    target: this.chatServiceUrl,
    changeOrigin: true,
  });

  private readonly notificationProxy = createRestProxy({
    target: this.notificationServiceUrl,
    changeOrigin: true,
  });

  private readonly notificationSocketProxy = createProxyMiddleware({
    target: this.notificationServiceUrl,
    changeOrigin: true,
    pathRewrite: {
      // notification-service mounts its socket.io server at /notification-socket.io,
      // not /socket.io — this must match that path or the handshake 404s.
      '^/notification/socket\\.io': '/notification-socket.io',
    },
  }) as UpgradeableProxy;

  private getPathname(url: string): string {
    return url.split('?', 1)[0];
  }

  private getUpgradeProxy(pathname: string): UpgradeableProxy | null {
    if (pathname.startsWith('/chat-socket.io')) {
      return this.chatSocketProxy;
    }
    if (pathname.startsWith('/location/socket.io')) {
      return this.locationSocketProxy;
    }
    if (pathname.startsWith('/dispatch/socket.io')) {
      return this.dispatcherSocketProxy;
    }
    if (pathname.startsWith('/notification/socket.io')) {
      return this.notificationSocketProxy;
    }
    if (pathname.startsWith('/socket.io')) {
      return this.legacyLocationSocketProxy;
    }
    if (pathname.startsWith('/ws/orders')) {
      return this.orderProxy as UpgradeableProxy;
    }
    return null;
  }

  /**
   * Routes WebSocket upgrades explicitly. http-proxy-middleware must not
   * subscribe every downstream proxy to the same HTTP server, otherwise the
   * first proxy can consume an upgrade intended for another service.
   */
  upgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const proxy = this.getUpgradeProxy(this.getPathname(req.url || '/'));
    if (!proxy) {
      return false;
    }

    proxy.upgrade(req, socket, head);
    return true;
  }

  use(req: Request, res: Response, next: NextFunction) {
    const pathname = this.getPathname(req.originalUrl);
    console.log(`[API Gateway] Incoming: ${req.method} ${req.originalUrl}`);

    // Trang /admin/logs: gateway tự trả lời (AdminLogsController đọc log qua
    // docker-socket-proxy), không chuyển tiếp. Phải thoát TRƯỚC khi ghi đè
    // req.url bên dưới: Express ghép lại tiền tố đã cắt vào req.url sau next(),
    // url đầy đủ sẽ bị nhân đôi và router của Nest trả 404.
    if (/^\/api\/v1\/admin\/logs(?:\/|$)/.test(pathname)) {
      return next();
    }

    // Nest's route matcher can strip a prefix. Preserve the complete path for
    // every downstream service and for pathRewrite rules below.
    req.url = req.originalUrl;

    // Agent is an authenticated Dispatcher surface; match a complete segment.
    // Human approval is a business write in Dispatcher, never the read-only Agent host.
    if (/^\/api\/v1\/dispatch\/agent-proposals\/[^/]+\/approval$/.test(pathname)) {
      return this.dispatcherAgentApprovalProxy(req, res, next);
    }
    if (/^\/api\/v1\/agent(?:\/|$)/.test(pathname)) {
      return this.dispatcherAgentProxy(req, res, next);
    }

    // The QA Swagger UI and Storage spec are available only when explicitly
    // enabled in the local stack. Production returns 404 before generic routes.
    if (pathname === '/swagger' || pathname.startsWith('/swagger/') || pathname === '/swagger-json' ||
        pathname.startsWith('/dev/storage/v3/api-docs')) {
      if (process.env.SWAGGER_ENABLED !== 'true') return res.status(404).json({ message: 'Not found' });
      return pathname.startsWith('/dev/storage/')
        ? this.storageDocsProxy(req, res, next)
        : this.dispatcherProxy(req, res, next);
    }

    // Internal service contracts are reachable only on the private Docker
    // network. Never proxy them from the public gateway, even for a valid
    // end-user JWT; AuthMiddleware also strips any client-supplied internal key.
    if (/^\/api\/v1\/orders\/internal(?:\/|$)/.test(pathname)) {
      return res.status(404).json({ message: 'Not found' });
    }

    // Match the full path segment before generic substring routes. Ownership
    // requests must reach IAM, including malformed IDs that IAM will reject.
    if (/^\/(?:api\/)?v1\/enterprises(?:\/|$)/.test(pathname)) {
      console.log(`[API Gateway] Routing enterprise lookup to IAM Service: ${this.iamServiceUrl}`);
      return this.iamProxy(req, res, next);
    }

    // Quản lý tài khoản của web admin (/admin/users) do IAM phục vụ. Không có nhánh
    // này thì /api/v1/admin/users rơi xuống fallback fleet, còn path con chứa
    // "/orders", "/upload"... sẽ bị các nhánh `includes` bên dưới bắt nhầm.
    if (/^\/(?:api\/)?v1\/admin\/users(?:\/|$)/.test(pathname)) {
      console.log(`[API Gateway] Routing admin user management to IAM Service: ${this.iamServiceUrl}`);
      return this.iamProxy(req, res, next);
    }

    if (pathname.startsWith('/chat-socket.io')) {
      console.log(`[API Gateway] Routing to Chat Service: ${this.chatServiceUrl}`);
      return this.chatSocketProxy(req, res, next);
    }
    if (pathname.startsWith('/location/socket.io')) {
      console.log(`[API Gateway] Routing to Location Service: ${this.locationServiceUrl}`);
      return this.locationSocketProxy(req, res, next);
    }
    if (pathname.startsWith('/dispatch/socket.io')) {
      console.log(`[API Gateway] Routing to Dispatcher Service: ${this.dispatcherServiceUrl}`);
      return this.dispatcherSocketProxy(req, res, next);
    }
    if (pathname.startsWith('/notification/socket.io')) {
      console.log(`[API Gateway] Routing to Notification Service: ${this.notificationServiceUrl}`);
      return this.notificationSocketProxy(req, res, next);
    }
    if (pathname.startsWith('/socket.io')) {
      console.log(`[API Gateway] Routing legacy socket to Location Service: ${this.locationServiceUrl}`);
      return this.legacyLocationSocketProxy(req, res, next);
    }
    if (pathname.startsWith('/ws/orders')) {
      console.log(`[API Gateway] Routing order WebSocket to Order Service: ${this.orderServiceUrl}`);
      return this.orderProxy(req, res, next);
    }
    if (pathname.startsWith('/api/v1/locations')) {
      console.log(`[API Gateway] Routing to Location Service: ${this.locationServiceUrl}`);
      return this.locationProxy(req, res, next);
    }
    if (pathname.includes('/upload')) {
      console.log(`[API Gateway] Routing to Storage Service: ${this.storageServiceUrl}`);
      return this.storageProxy(req, res, next);
    }
    // REST của chat nằm dưới /api/v1/chat/orders/... nên phải khớp trước nhánh
    // "/orders" bên dưới, không thì bị đẩy nhầm sang order-service.
    if (/^\/api\/v1\/chat(?:\/|$)/.test(pathname)) {
      console.log(`[API Gateway] Routing to Chat Service: ${this.chatServiceUrl}`);
      return this.chatProxy(req, res, next);
    }
    // /api/v1/dispatch/orders/{id}/handoff-location là API của dispatcher nhưng
    // chứa "/orders": phải khớp tiền tố /dispatch trước nhánh "/orders" bên dưới.
    if (/^\/api\/v1\/dispatch(?:\/|$)/.test(pathname)) {
      console.log(`[API Gateway] Routing to Dispatcher Service: ${this.dispatcherServiceUrl}`);
      return this.dispatcherProxy(req, res, next);
    }
    if (pathname.includes('/orders')) {
      console.log(`[API Gateway] Routing to Order Service: ${this.orderServiceUrl}`);
      return this.orderProxy(req, res, next);
    }
    // Đánh giá tài xế, hạng thành viên và ranh giới hành chính (geo) do
    // order-service quản lý. Phải khớp trước nhánh fleet mặc định —
    // /api/v1/ratings/drivers/me không được rơi vào fleet chỉ vì chứa "/drivers".
    if (/^\/api\/v1\/(?:ratings|tiers|geo|enterprise-loyalty)(?:\/|$)/.test(pathname)) {
      console.log(`[API Gateway] Routing ratings/tiers/geo to Order Service: ${this.orderServiceUrl}`);
      return this.orderProxy(req, res, next);
    }
    if (pathname.includes('/dispatch') || pathname.includes('/manifests') || pathname.includes('/addon-offers')) {
      console.log(`[API Gateway] Routing to Dispatcher Service: ${this.dispatcherServiceUrl}`);
      return this.dispatcherProxy(req, res, next);
    }
    if (pathname.includes('/routing') || pathname.includes('/routes') || pathname.includes('/pricing')) {
      console.log(`[API Gateway] Routing to AI Routing Service: ${this.aiRoutingServiceUrl}`);
      return this.aiRoutingProxy(req, res, next);
    }
    if (pathname.includes('/auth') || pathname.includes('/admin/kyc') || pathname.includes('/documents')) {
      console.log(`[API Gateway] Routing to IAM Service: ${this.iamServiceUrl}`);
      return this.iamProxy(req, res, next);
    }
    if (
      pathname.includes('/wallets') ||
      pathname.includes('/payments') ||
      pathname.includes('/sepay')
    ) {
      console.log(`[API Gateway] Routing to Payment Service: ${this.paymentServiceUrl}`);
      return this.paymentProxy(req, res, next);
    }
    if (pathname.includes('/notifications')) {
      console.log(`[API Gateway] Routing to Notification Service: ${this.notificationServiceUrl}`);
      return this.notificationProxy(req, res, next);
    }
    if (pathname.startsWith('/api') || pathname.startsWith('/v1')) {
      console.log(`[API Gateway] Routing to Fleet Service: ${this.fleetServiceUrl}`);
      return this.fleetProxy(req, res, next);
    }
    next();
  }
}
