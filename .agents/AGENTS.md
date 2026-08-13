# Vector Backend Global Rules

## IAM Service Rules

You must strictly follow these rules when working in the `iam-service` project:

1. **Tech Convention Compliance**: All new code, refactoring, and directory structure modifications MUST adhere to the `Tech Convention` skill defined in `.agents/iam-service/skills/tech-convention/SKILL.md`. Before creating any new classes or modifying the project structure, review this skill to ensure naming, packaging, and architectural rules are strictly maintained. Do not deviate from these conventions under any circumstances unless explicitly requested by the user.

2. **Git Workflow Compliance**: When creating branches or writing commit messages for this service, you MUST adhere to the `Git Workflow` skill loaded from the global directory (`.agents/skills/git-workflow/SKILL.md`). Ensure the branch prefix is `*/iam-service/*` and the commit scope is `(iam-service)`.

## Cập nhật Tài Liệu & Kiến Trúc (Architecture & Event Sync Rule)

- **Đồng bộ Tài liệu:** Khi có bất kỳ chỉnh sửa nào về cấu trúc service (thêm/sửa DB entity, thay đổi luồng Controller/Service) hoặc cấu hình RabbitMQ (đổi tên Exchange, Queue, Routing Key, hoặc payload sự kiện), bạn **PHẢI** chủ động cập nhật lại các tài liệu SKILL tương ứng trong thư mục `.agents/skills/` để đảm bảo tài liệu luôn phản ánh chính xác source code.

## API Gateway Routing Rule

- **API Gateway Sync:** Khi t?o ho?c ch?nh s?a b?t k? controller/endpoint n�o ? c�c microservices (nh� iam-service, leet-service, order-service, storage-service), b?n **B?T BU?C** ph?i ki?m tra v� c?p nh?t file proxy.middleware.ts trong pi-gateway �? �?m b?o Next.js frontend c� th? giao ti?p ��?c th�ng qua Gateway m� kh�ng b? l?i 404. Ph?i tu�n th? danh s�ch �nh x? path (Context Paths Map) ��?c �?nh ngh?a trong skill pi-gateway-management.
