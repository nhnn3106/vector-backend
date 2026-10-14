"""Chỉ quản trị viên (SUPER_ADMIN) mới gọi được API sửa bảng giá.

api-gateway đã kiểm token và chặn phiên bị thu hồi, nhưng service vẫn tự kiểm
chữ ký JWT thay vì tin header ``X-Roles``: ai chạm được thẳng vào cổng nội bộ
8087 thì gateway không giúp được gì. Cách kiểm giữ đúng như
``dispatcher-auth.guard.ts`` (HMAC-SHA với ``JWT_SECRET`` dùng chung, chỉ
HS256/384/512) để cả hệ thống chỉ có một cách hiểu về token, và chỉ dùng thư
viện chuẩn — không thêm phụ thuộc mới.
"""

import base64
import binascii
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple

from fastapi import Header, HTTPException

#: Vai trò do iam-service cấp (RoleType.SUPER_ADMIN); chấp nhận cả dạng có tiền tố ROLE_.
SUPER_ADMIN_ROLES = frozenset({"SUPER_ADMIN", "ROLE_SUPER_ADMIN"})

_ALGORITHMS = {"HS256": hashlib.sha256, "HS384": hashlib.sha384, "HS512": hashlib.sha512}


class AccessTokenError(ValueError):
    """Token không dùng được (sai định dạng, sai chữ ký, hết hạn…)."""


@dataclass(frozen=True)
class AdminIdentity:
    user_id: str
    display_name: Optional[str]
    roles: Tuple[str, ...]


def _b64url_decode(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


def verify_access_token(token: str, secret: str, now: Optional[float] = None) -> Dict[str, Any]:
    """Kiểm chữ ký và hạn của access token; trả về claims."""
    parts = token.split(".")
    if len(parts) != 3 or not all(parts):
        raise AccessTokenError("Token sai định dạng.")
    try:
        header = json.loads(_b64url_decode(parts[0]))
        claims = json.loads(_b64url_decode(parts[1]))
        signature = _b64url_decode(parts[2])
        signing_input = "{}.{}".format(parts[0], parts[1]).encode("ascii")
    except (ValueError, binascii.Error) as error:
        raise AccessTokenError("Token sai định dạng.") from error
    if not isinstance(header, dict) or not isinstance(claims, dict):
        raise AccessTokenError("Token sai định dạng.")

    digest = _ALGORITHMS.get(header.get("alg"))
    if digest is None:
        raise AccessTokenError("Thuật toán ký không được hỗ trợ.")
    expected = hmac.new(secret.encode("utf-8"), signing_input, digest).digest()
    if not hmac.compare_digest(signature, expected):
        raise AccessTokenError("Chữ ký token không khớp.")

    expires_at = claims.get("exp")
    if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)):
        raise AccessTokenError("Token thiếu thời hạn.")
    if expires_at <= (time.time() if now is None else now):
        raise AccessTokenError("Token đã hết hạn.")
    if not isinstance(claims.get("sub"), str) or not claims["sub"]:
        raise AccessTokenError("Token thiếu danh tính người dùng.")
    return claims


def require_super_admin(
    authorization: Optional[str] = Header(default=None),
) -> AdminIdentity:
    """Dependency FastAPI: 401 nếu chưa đăng nhập hợp lệ, 403 nếu không phải SUPER_ADMIN."""
    secret = os.environ.get("JWT_SECRET")
    if not secret:
        # Fail closed: thiếu secret mà vẫn cho qua thì ai cũng sửa được giá.
        raise HTTPException(status_code=503, detail="ai-routing-service chưa cấu hình JWT_SECRET.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Thiếu header Authorization: Bearer.")
    try:
        claims = verify_access_token(authorization[7:].strip(), secret)
    except AccessTokenError as error:
        raise HTTPException(status_code=401, detail=str(error)) from error

    raw_roles = claims.get("roles")
    roles = tuple(role for role in raw_roles if isinstance(role, str)) if isinstance(raw_roles, list) else ()
    if not SUPER_ADMIN_ROLES.intersection(roles):
        raise HTTPException(
            status_code=403,
            detail="Chỉ quản trị viên (SUPER_ADMIN) được xem và sửa bảng giá cước.",
        )
    display_name = claims.get("display_name")
    return AdminIdentity(
        user_id=claims["sub"],
        display_name=display_name if isinstance(display_name, str) and display_name.strip() else None,
        roles=roles,
    )


def require_user(
    authorization: Optional[str] = Header(default=None),
) -> AdminIdentity:
    """Dependency FastAPI: mọi người dùng đã đăng nhập (DN, tài xế, admin) — 401 nếu không."""
    secret = os.environ.get("JWT_SECRET")
    if not secret:
        raise HTTPException(status_code=503, detail="ai-routing-service chưa cấu hình JWT_SECRET.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Thiếu header Authorization: Bearer.")
    try:
        claims = verify_access_token(authorization[7:].strip(), secret)
    except AccessTokenError as error:
        raise HTTPException(status_code=401, detail=str(error)) from error
    raw_roles = claims.get("roles")
    roles = tuple(role for role in raw_roles if isinstance(role, str)) if isinstance(raw_roles, list) else ()
    display_name = claims.get("display_name")
    return AdminIdentity(
        user_id=claims["sub"],
        display_name=display_name if isinstance(display_name, str) and display_name.strip() else None,
        roles=roles,
    )
