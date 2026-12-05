# Kịch bản quay: phần điều phối và bộ định thời (khoảng 3 phút)

Đi kèm lời thuyết trình ở `ThuyetTrinh_DieuPhoi_BoDinhThoi.md`. Quay từng cảnh riêng rồi ghép, thu giọng sau.

Tên container lấy từ `docker-compose.yml`: `vector_osrm`, `vector_ai_routing_service`, `vector_dispatcher_service`. Chạy compose kèm `docker-compose.local-db.yml` như ghi chú DB local, vì `.env` vẫn trỏ Neon/Atlas.

## Chuẩn bị trước khi bấm quay

- Có ít nhất 3 tài xế giả lập đang AVAILABLE quanh khu vực lấy hàng, 1 tài xế đang chạy chuyến (để thấy ghép đơn).
- Mở sẵn 3 cửa sổ, đặt cạnh nhau: dashboard điều phối (admin web), log `vector_dispatcher_service`, log `vector_ai_routing_service`. Cỡ chữ terminal to (ít nhất 16 pt), nền tối, lọc log bằng `grep` để khỏi tràn màn hình.
- Chuẩn bị 3 đơn tạo sẵn trong form (chưa bấm), để bấm liên tiếp trong 2–3 giây.
- Chạy thử toàn bộ một lần trước khi quay. Ghi lại thời gian từ lúc tạo đơn đến lúc chuyến hiện trên dashboard.

## Cảnh 1 (0:00–0:45) — Slide 1, bộ định thời

**Màn hình:** slide 1 (sơ đồ 2 làn + bảng cron). Phóng to dòng "5 giây" khi nói về hạn chào chuyến.

**Việc làm:** không cần thao tác. Cuối cảnh, cắt sang terminal log dispatcher, cho thấy một dòng log định kỳ để người xem thấy cron chạy thật:

```powershell
docker logs -f --since 2m vector_dispatcher_service 2>&1 | Select-String "recovery|Fast recovery|Re-dispatching|Skipping"
```

**Lưu ý:** log `Found N unassigned CREATED order unit(s). Triggering auto-dispatch.` chỉ xuất hiện khi có đơn chưa gán. Muốn có dòng này, tạo một đơn khi tất cả tài xế đang OFFLINE (hoặc ngoài bán kính), đợi tới tick 20 giây, rồi cho một tài xế vào ca. Sau đó cắt hai đoạn: đơn bị kẹt, rồi chuyến được chào ngay (đó là `triggerFastRecoveryCheck`, bỏ qua khoảng lùi).

## Cảnh 2 (0:45–2:00) — Slide 2, luồng điều phối chạy thật

**Màn hình:** chia đôi. Trái: web doanh nghiệp, phải: dashboard điều phối + log ai-routing.

**Việc làm, theo thứ tự:**
1. Tạo liên tiếp 3 đơn có điểm lấy hàng gần nhau (cùng bán kính 3 km) trên web doanh nghiệp. Cho người xem thấy 3 đơn vào gần như cùng lúc.
2. Chuyển sang dashboard điều phối: các đơn chuyển từ `CREATED` sang đã có chuyến `OFFERED`.
3. Mở log dispatcher, lọc các dòng bán kính:

```powershell
docker logs --since 2m vector_dispatcher_service 2>&1 | Select-String "Searching for vehicles|AI Routing|Eligible Fleet|clusters"
```

   Chỉ vào dòng `Searching for vehicles within 3km radius...` rồi `AI Routing successfully assigned orders within 3km`. Nếu quay được một lần phải nới (đặt tài xế rảnh ở khoảng 5 km), sẽ thấy `Expanding radius...`, đó là cảnh minh hoạ tốt nhất cho "nới dần 2 km".
4. Mở app tài xế (giả lập): chuyến hiện ra, đếm ngược 60 giây. Bấm nhận.
5. Cảnh ghép đơn: tạo thêm một đơn có điểm lấy nằm dọc tuyến của tài xế đang chạy, app tài xế nhận được đề nghị ghép (add-on offer).

**Chèn hình minh hoạ:** trong lúc nói "OSRM trả ma trận", chuyển sang slide sơ đồ ai-routing (OSRM → OR-Tools → xếp hàng 3D). Không cần demo trực tiếp.

## Cảnh 3 (2:00–2:50) — Slide 3, dự phòng

Chọn hai demo thật và hai demo bằng slide. Không cố demo hết bốn tầng bằng thao tác thật.

**3a. OSRM chết → haversine (quay thật, 25 giây):**

```powershell
docker stop vector_osrm
```

Tạo một đơn. Rồi chỉ ra dòng log:

```powershell
docker logs --since 1m vector_ai_routing_service 2>&1 | Select-String "OSRM distance matrix failed|Haversine"
```

Dòng cần thấy: `OSRM distance matrix failed: ... Falling back to Haversine.` Đơn vẫn ra chuyến. Quay xong chạy ngay:

```powershell
docker start vector_osrm
```

Nhớ nói rõ trong video: kết quả lúc này dùng đường chim bay, kém chính xác hơn, nhưng hệ thống không dừng.

**3b. Tài xế bỏ qua chào chuyến → chào lại (quay thật, 15 giây):** để app tài xế không bấm gì, hoặc bấm từ chối. Trên dashboard thấy chuyến quay lại `CREATED`/chào cho xe khác (lần 2/4). Nếu muốn nhanh, đặt `MANIFEST_OFFER_TIMEOUT_SECONDS` thấp hơn (ví dụ 15) trong môi trường quay rồi nhớ đưa về 60.

**3c. OR-Tools lỗi → heuristic (không quay thật, dùng slide):** không có cách an toàn để làm OR-Tools lỗi trong lúc demo mà không sửa code. Hiện bảng benchmark: tổng quãng đường của bộ dự phòng so với OR-Tools (tỷ lệ 1,00–1,16). Lấy số trực tiếp từ kết quả trong `ThucNghiem_VRP.tex` / `benchmarks/vrp`, đừng đọc từ trí nhớ.

**3d. ai-routing quá tải (503) → đơn chờ rồi nhặt lại:** chỉ nói bằng lời, kèm một dòng chữ trên slide: "503 → đơn giữ CREATED → cron 20 s nhặt lại". Số liệu thật từ kiểm thử tải lần 10 (chuyến 99%, hết lỗi giữ chỗ) có thể dùng làm bằng chứng, nhưng kiểm lại trước khi nêu.

## Cảnh 4 (2:50–3:00) — chốt

Một câu: "Đường chính chạy theo sự kiện, bộ định thời và các phương án lùi bảo đảm không đơn nào bị bỏ quên."

## Danh sách cảnh dự phòng (quay thêm để thay khi hỏng)

- Một đoạn dashboard điều phối thấy 3 đơn thành 1 chuyến (không log).
- Một đoạn cận cảnh dòng log `Expanding radius...`.
- Một đoạn app tài xế nhận chuyến thành công.
- Cảnh OSRM chết, quay hai lần (lần 2 dùng nếu lần 1 quên bật lại log).

## Rủi ro khi quay

- **Dừng OSRM sẽ ảnh hưởng cả báo giá**: web doanh nghiệp sẽ báo giá bằng quãng đường ước tính trong lúc OSRM tắt (đúng thiết kế, nhưng người xem thấy giá khác). Tạo đơn bằng báo giá có sẵn từ trước hoặc nói rõ điều này.
- **Đừng quay trên cấu hình trỏ vào EC2/Neon thật**: ghi chú trước đây cho thấy `.env` của web có lúc trỏ EC2. Kiểm tra URL gateway trước khi bấm tạo đơn, kẻo tạo đơn thật vào hệ thống đang chạy.
- **Cron 20 giây phụ thuộc thời gian**: cảnh 1 phải đợi tới tick; quay dư 40 giây rồi cắt.
- **Cờ chống chạy chồng**: nếu tạo quá nhiều đơn cùng lúc, log sẽ có dòng `Previous recovery tick is still running; skipping`. Đây là hành vi đúng, không phải lỗi, nhưng có thể gây hiểu nhầm trong video; chỉ tạo 3 đơn.
