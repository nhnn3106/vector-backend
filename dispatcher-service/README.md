# dispatcher-service

NestJS + TypeORM. Điều phối đơn, chuyến (manifest), điểm dừng (stop), offer/add-on.

## Hằng số trạng thái

Trạng thái chuyến/điểm dừng/offer add-on/điều phối đơn nằm ở `src/entities/statuses.ts`
(`ManifestStatus`, `StopStatus`, `AddonOfferStatus`, `OrderDispatchStatus` và các nhóm
`LIVE_MANIFEST_STATUSES`, `RUNNING_MANIFEST_STATUSES`, `CLOSED_MANIFEST_STATUSES`,
`TERMINAL_STOP_STATUSES`). Giá trị chuỗi được lưu xuống DB, không đổi.

Không viết literal trạng thái trong `src/dispatch`. Kiểm bằng:

```bash
bash scripts/check-status-literals.sh   # exit 1 nếu còn literal
```

Literal cố ý giữ (trạng thái đơn/kiện của order-service, miền khác, SQL được test ghim...)
được đánh dấu bằng comment `status-literal-ok: <lý do>` ở cuối dòng.

## Test

```bash
npx jest            # gồm snapshot ánh xạ ORM (src/entities/orm-mapping.snapshot.spec.ts)
npx jest --ci       # snapshot lệch sẽ fail; không dùng -u trừ khi chủ ý đổi ánh xạ (kèm migration)
```
