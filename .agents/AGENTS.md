# Vector Backend Global Rules

## IAM Service Rules

You must strictly follow these rules when working in the `iam-service` project:

1. **Tech Convention Compliance**: All new code, refactoring, and directory structure modifications MUST adhere to the `Tech Convention` skill defined in `.agents/iam-service/skills/tech-convention/SKILL.md`. Before creating any new classes or modifying the project structure, review this skill to ensure naming, packaging, and architectural rules are strictly maintained. Do not deviate from these conventions under any circumstances unless explicitly requested by the user.

2. **Git Workflow Compliance**: When creating branches or writing commit messages for this service, you MUST adhere to the `Git Workflow` skill loaded from the global directory (`.agents/skills/git-workflow/SKILL.md`). Ensure the branch prefix is `*/iam-service/*` and the commit scope is `(iam-service)`.

## Cáº­p nháº­t TÃ i Liá»‡u & Kiáº¿n TrÃºc (Architecture & Event Sync Rule)

- **Äá»“ng bá»™ TÃ i liá»‡u:** Khi cÃ³ báº¥t ká»³ chá»‰nh sá»­a nÃ o vá» cáº¥u trÃºc service (thÃªm/sá»­a DB entity, thay Ä‘á»•i luá»“ng Controller/Service) hoáº·c cáº¥u hÃ¬nh RabbitMQ (Ä‘á»•i tÃªn Exchange, Queue, Routing Key, hoáº·c payload sá»± kiá»‡n), báº¡n **PHáº¢I** chá»§ Ä‘á»™ng cáº­p nháº­t láº¡i cÃ¡c tÃ i liá»‡u SKILL tÆ°Æ¡ng á»©ng trong thÆ° má»¥c `.agents/skills/` Ä‘á»ƒ Ä‘áº£m báº£o tÃ i liá»‡u luÃ´n pháº£n Ã¡nh chÃ­nh xÃ¡c source code.

## API Gateway Routing Rule

- **API Gateway Sync:** Khi t?o ho?c ch?nh s?a b?t k? controller/endpoint nào ? các microservices (nhı iam-service, leet-service, order-service, storage-service), b?n **B?T BU?C** ph?i ki?m tra và c?p nh?t file proxy.middleware.ts trong pi-gateway ğ? ğ?m b?o Next.js frontend có th? giao ti?p ğı?c thông qua Gateway mà không b? l?i 404. Ph?i tuân th? danh sách ánh x? path (Context Paths Map) ğı?c ğ?nh ngh?a trong skill pi-gateway-management.

## RabbitMQ Event Registry Rule

- **Ğ?ng b? Event Registry:** Khi phát tri?n tính nãng liên quan ğ?n RabbitMQ (thêm Publisher/Consumer), B?N B?T BU?C ph?i ğ?c và c?p nh?t b?ng Event Registry n?m trong m?c 5 c?a .agents/skills/rabbitmq-event-management/SKILL.md ğ? ğ?m b?o tài li?u luôn ğ?ng b? v?i code.
