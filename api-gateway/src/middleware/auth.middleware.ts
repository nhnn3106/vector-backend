import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Redis from 'ioredis';

type JwtClaims = {
  sub?: string;
  exp?: number;
  roles?: string[];
  /** Id cua Session (iam-service) gan voi token - xem revoked:sid:* ben duoi. */
  sid?: string;
};

/** Cung mot key/channel voi AuthServiceImpl.revokeAllSessions (iam-service). */
const REVOKED_SESSION_PREFIX = 'revoked:sid:';

/**
 * Xác minh chữ ký JWT một lần tại cửa ngõ, rồi truyền danh tính đã giải mã
 * xuống downstream qua `X-User-Id` / `X-Roles`.
 *
 * Lớp này KHÔNG thay thế việc từng service tự kiểm chữ ký: nếu ai đó chạm
 * thẳng được vào cổng nội bộ thì gateway không giúp được gì. Nó chặn sớm,
 * ghi log tập trung và cung cấp sẵn danh tính để service khỏi giải mã lại.
 *
 * Thuật toán xác minh giữ đúng cách làm của `location.gateway.ts` và
 * `dispatch.gateway.ts` (HMAC-SHA từ `node:crypto`) để cả hệ thống chỉ có
 * một cách hiểu về token, không thêm phụ thuộc mới.
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AuthMiddleware.name);

  /**
   * Header do hạ tầng tự đặt — client gửi lên sẽ bị xoá vô điều kiện, vì các
   * service Spring coi chúng là bằng chứng danh tính đã xác thực; để lọt từ
   * ngoài vào là mất sạch tác dụng của lớp xác thực.
   */
  private static readonly SPOOFABLE_HEADERS = ['x-user-id', 'x-roles'];

  /**
   * `x-internal-api-key` KHÔNG nằm trong SPOOFABLE_HEADERS ở trên vì
   * driver-simulator là caller ngoài duy nhất được phép mang header này qua
   * gateway — nó gọi đúng `/v1/auth/simulator-token` (xem README driver-
   * simulator) để lấy token thay mật khẩu thật. iam-service tự bảo vệ endpoint
   * đó bằng so sánh constant-time + `app.driver-simulator.enabled` (chỉ bật ở
   * dev/test, xem AuthController.isValidInternalKey), nên gateway chỉ cần
   * chặn header này lọt sang MỌI path khác, không cần chặn ở path này.
   */
  private static readonly INTERNAL_KEY_HEADER = 'x-internal-api-key';
  private static readonly INTERNAL_KEY_ALLOWED_PATH = '/v1/auth/simulator-token';

  /** Đường dẫn phải mở để người dùng còn đăng nhập được, và cho webhook ngoài. */
  private static readonly PUBLIC_PREFIXES = [
    '/v1/auth',
    '/api/v1/auth',
    '/api/v1/sepay',
    // Giấy phép kinh doanh nộp lúc đăng ký: người đăng ký chưa có tài khoản.
    // Chỉ nhánh `registration`, không phải cả `/api/v1/upload` — các nhánh còn
    // lại nhận driverId từ client và bắt buộc có token.
    '/api/v1/upload/registration',
    '/v1/upload/registration',
    // Quét GPLX/đăng kiểm bằng AI lúc đăng ký: người dùng chưa có tài khoản
    // nên chưa có token. iam-service tự permitAll nhánh này (xem
    // DocumentController), gateway phải mở cùng đường mới tới được service.
    '/api/v1/documents',
    '/v1/documents',
    '/api/v1/payments/sepay-webhook',
    '/api/v1/payments/webhook',
    '/v3/api-docs',
    '/swagger-ui',
  ];

  /**
   * Đường dẫn công khai phải khớp NGUYÊN VĂN (không phải tiền tố).
   *
   * Link theo dõi đơn cho người nhận (order-service OrderTrackingController):
   * đúng một đoạn token base64url sau `/api/v1/orders/track/`. Không dùng
   * PUBLIC_PREFIXES vì tiền tố sẽ mở luôn `/api/v1/orders/track/x/../...` —
   * gateway không chuẩn hoá `..`, nên chặn ở dạng chặt nhất có thể; phần còn
   * lại của `/api/v1/orders` vẫn bắt buộc có token.
   */
  private static readonly PUBLIC_PATTERNS = [
    /^\/api\/v1\/orders\/track\/[A-Za-z0-9_-]{16,64}$/,
    // Người nhận báo thiếu kiện từ trang tra cứu (order-service kiểm 4 số cuối SĐT).
    /^\/api\/v1\/orders\/track\/[A-Za-z0-9_-]{16,64}\/missing-report$/,
  ];

  /**
   * Các socket tự xác thực trong gateway riêng của chúng (xem
   * `location.gateway.ts`, `dispatch.gateway.ts`). Chặn ở đây sẽ làm hỏng
   * bước handshake polling của socket.io.
   *
   * `/chat` (bare prefix) không khớp path REST thật (`/api/v1/chat/...`) nên
   * mục này không loại trừ được request REST nào — chat REST vẫn đi qua JWT
   * check bên dưới như bình thường. Chỉ `/chat-socket.io` mới thực sự cần
   * tự xác thực ở gateway riêng của nó, cùng lý do với các socket khác.
   */
  private static readonly SELF_AUTH_PREFIXES = [
    '/socket.io',
    '/location/socket.io',
    '/dispatch/socket.io',
    '/notification/socket.io',
    '/ws/orders',
    '/chat-socket.io',
    '/chat',
  ];

  private readonly algorithms: Record<string, string> = {
    HS256: 'sha256',
    HS384: 'sha384',
    HS512: 'sha512',
  };

  /**
   * Cung mot key voi AuthServiceImpl.revokeAllSessions (iam-service). Chi
   * tao client khi co REDIS_HOST — thieu cau hinh (vi du chay unit test) thi
   * bo qua buoc kiem tra thu hoi thay vi treo cho ket noi khong bao gio toi.
   */
  private readonly redisClient: Redis | null = process.env.REDIS_HOST
    ? new Redis({
        host: process.env.REDIS_HOST,
        port: parseInt(process.env.REDIS_PORT || '6379', 10),
        password: process.env.REDIS_PASSWORD,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      })
    : null;

  private static readonly REVOKED_SESSION_PREFIX = 'revoked:sid:';

  async use(req: Request, res: Response, next: NextFunction) {
    const pathname = req.originalUrl.split('?', 1)[0];

    // Xoá trước mọi thứ: nếu không, client chỉ cần tự gửi X-User-Id là mạo danh được.
    for (const header of AuthMiddleware.SPOOFABLE_HEADERS) {
      delete req.headers[header];
    }
    if (pathname !== AuthMiddleware.INTERNAL_KEY_ALLOWED_PATH) {
      delete req.headers[AuthMiddleware.INTERNAL_KEY_HEADER];
    }

    if (req.method === 'OPTIONS' || pathname === '/' || this.isExempt(pathname)) {
      return next();
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      // Fail closed: thiếu secret mà vẫn cho qua thì cửa ngõ coi như không tồn tại.
      this.logger.error('JWT_SECRET chưa được cấu hình — từ chối toàn bộ request cần xác thực.');
      res.status(500).json({ message: 'Gateway chưa cấu hình JWT_SECRET.' });
      return;
    }

    let claims: JwtClaims;
    try {
      claims = this.verifyToken(this.getAccessToken(req), secret);
    } catch (error) {
      this.logger.warn(`401 ${req.method} ${pathname}: ${(error as Error).message}`);
      res.status(401).json({ message: 'Yêu cầu chưa được xác thực.' });
      return;
    }

    if (claims.sid && (await this.isSessionRevoked(claims.sid))) {
      this.logger.warn(`401 ${req.method} ${pathname}: session ${claims.sid} đã bị thu hồi.`);
      res.status(401).json({ message: 'Phiên đăng nhập đã bị thu hồi.' });
      return;
    }

    req.headers['x-user-id'] = claims.sub as string;
    if (claims.roles?.length) {
      req.headers['x-roles'] = claims.roles.join(',');
    }

    next();
  }

  /**
   * Fail-open: Redis chỉ là lớp hủy sớm cho single-session, không phải nguồn
   * xác thực chính (chữ ký/hạn JWT vẫn là lớp đó) — Redis chập chờn không nên
   * kéo sập toàn bộ API.
   */
  private async isSessionRevoked(sessionId: string): Promise<boolean> {
    if (!this.redisClient) {
      return false;
    }
    try {
      const revoked = await this.redisClient.get(AuthMiddleware.REVOKED_SESSION_PREFIX + sessionId);
      return Boolean(revoked);
    } catch (error) {
      this.logger.warn(`Không kiểm tra được session revoke (fail-open): ${(error as Error).message}`);
      return false;
    }
  }

  private isExempt(pathname: string): boolean {
    if (process.env.SWAGGER_ENABLED === 'true' &&
      (pathname === '/swagger' || pathname.startsWith('/swagger/') ||
        pathname === '/swagger-json' || pathname.startsWith('/dev/storage/v3/api-docs'))) {
      return true;
    }
    if (AuthMiddleware.PUBLIC_PATTERNS.some((pattern) => pattern.test(pathname))) {
      return true;
    }
    return [...AuthMiddleware.PUBLIC_PREFIXES, ...AuthMiddleware.SELF_AUTH_PREFIXES].some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
  }

  private getAccessToken(req: Request): string {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new Error('Thiếu header Authorization: Bearer.');
    }
    return authorization.slice(7);
  }

  private verifyToken(token: string, secret: string): Required<Pick<JwtClaims, 'sub'>> & JwtClaims {
    const [encodedHeader, encodedClaims, encodedSignature, ...extra] = token.split('.');
    if (!encodedHeader || !encodedClaims || !encodedSignature || extra.length) {
      throw new Error('Token sai định dạng.');
    }

    let header: { alg?: string };
    let claims: JwtClaims;
    try {
      header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(encodedClaims, 'base64url').toString('utf8'));
    } catch {
      throw new Error('Token sai định dạng.');
    }

    const digest = header.alg ? this.algorithms[header.alg] : undefined;
    if (!digest || !claims.sub || typeof claims.exp !== 'number') {
      throw new Error('Token không hợp lệ.');
    }

    const expected = createHmac(digest, secret)
      .update(`${encodedHeader}.${encodedClaims}`)
      .digest();
    const actual = Buffer.from(encodedSignature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      throw new Error('Chữ ký token không khớp.');
    }
    if (claims.exp * 1000 <= Date.now()) {
      throw new Error('Token đã hết hạn.');
    }

    return claims as Required<Pick<JwtClaims, 'sub'>> & JwtClaims;
  }
}
