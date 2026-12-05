# Phần trình bày: Luồng điều phối và bộ định thời

Thời lượng đề xuất: **khoảng 3 phút** trong video 10 phút (3 slide). Mọi số liệu dưới đây lấy từ code hiện tại (`dispatcher-service`, `ai-routing-service`), không phải số ước chừng.

"Bộ định thời" ở đây hiểu là các tác vụ `@Cron` / `@Interval` của dispatcher-service. Nếu thầy cô muốn nói đến thứ khác (ví dụ time limit của bộ giải), phần đó nằm ở slide 2.

---

## Slide 1 — Điều phối chạy theo sự kiện, bộ định thời chỉ là lưới an toàn

**Tiêu đề slide:** "Đơn mới đi ngay; bộ định thời nhặt lại mọi thứ bị rơi"

**Hình:** sơ đồ ngang, 2 làn.

- Làn trên (đường nhanh): `order.created` → gom lô → điều phối → chào chuyến cho tài xế.
- Làn dưới (đường dự phòng): các đồng hồ định thời quét DB, nhặt đơn/chào chuyến/ký quỹ bị kẹt.

**Bảng bộ định thời (chữ nhỏ bên phải):**

| Chu kỳ | Việc | Vì sao cần |
|---|---|---|
| 5 giây | Chào chuyến hết hạn (60 giây) → chào lại | Dùng cron đọc DB thay cho `setTimeout`, nên restart dịch vụ không làm mất hạn chào |
| 10 giây | Đề nghị ghép đơn vào chuyến đang chạy hết hạn | Như trên |
| 15 giây | Khôi phục bước giữ ký quỹ dở dang | Saga nhận chuyến lỗi giữa chừng thì tự hoàn tất hoặc hoàn tác |
| 20 giây | Nhặt đơn `CREATED` chưa có xe, điều phối lại | Đơn tới lúc hết xe, mất event, dispatcher restart |
| 2 giây | Xả hộp thư outbox (trạng thái điểm dừng) | Đảm bảo sự kiện đến RabbitMQ ít nhất một lần |
| 1 phút | Cập nhật bản đồ nhiệt nhu cầu | Cache sẵn cho dashboard |
| 5 phút | Đối soát trạng thái tài xế bên Fleet với chuyến đã đóng | Cập nhật Fleet lỗi thì tài xế không bị kẹt "bận" |

**Lời nói (khoảng 60 giây):**

> Đường chính của hệ thống là hướng sự kiện: đơn vừa tạo là vào điều phối ngay, không chờ đồng hồ nào cả. Nhưng trong thực tế luôn có chỗ rơi: lúc đơn tới thì chưa có tài xế rảnh, một event bị mất, hoặc dịch vụ restart giữa chừng. Vì vậy nhóm thêm một lớp bộ định thời làm lưới an toàn.
>
> Có một điểm em muốn nhấn mạnh: hạn của lời chào chuyến là 60 giây, nhưng em không dùng `setTimeout` trong bộ nhớ. Hạn được lưu trong DB, và cứ 5 giây một cron quét những chuyến đã quá hạn. Nhờ vậy dịch vụ restart xong vẫn xử lý đúng các lời chào đã tạo trước đó.
>
> Mỗi tác vụ đều có cờ chống chạy chồng: nếu lượt trước chưa xong thì lượt sau bỏ qua, không dồn việc.

**Ghi chú kỹ thuật cho phần hỏi đáp:**
- Cờ chống chạy chồng: `isRecoveringUnassignedOrders`, `escrowRecoveryRunning`, `fleetStatusReconciliationRunning`.
- Cron nhặt lại đơn không giải lại tất cả đơn chờ mỗi 20 giây. Đơn đã thử mà chưa có xe phải chờ **lùi dần: 20 → 40 → 80 → 160 giây, trần 300 giây**. Mỗi lượt tối đa **40 đơn cha**, ưu tiên đơn chưa thử lần nào, rồi EXPRESS, rồi đơn tạo sớm hơn (`recovery-batch.ts`).
- Khi có tài xế vừa vào ca, `triggerFastRecoveryCheck` chạy ngay và **bỏ qua khoảng lùi**, nên đơn không phải chờ hết backoff.
- Lý do làm backoff: kiểm thử tải 10/11 cho thấy đưa toàn bộ đơn chờ vào một bài VRP mỗi 20 giây làm ai-routing chiếm hết CPU, kéo báo giá và tạo đơn chậm theo.

---

## Slide 2 — Luồng điều phối: Redis GEO → OSRM → OR-Tools

**Tiêu đề slide:** "Từ một lô đơn tới chuyến: tìm xe theo bán kính, giải VRP trên ma trận đường thật"

**Hình:** sơ đồ dọc từng bước (đây là slide chính, nên dựng sơ đồ cho đẹp).

1. **Gom lô đơn mới.** Đơn tới trong lúc một lượt đang chạy thì xếp hàng, lượt sau lấy tối đa **40 kiện** (hàng chờ dài hơn 2 lô thì **80 kiện**). Tải thấp: đơn đi ngay, không chờ cửa sổ gom.
2. **Gom cụm theo điểm lấy hàng** (bán kính 3 km), mỗi cụm tìm xe quanh tâm cụm.
3. **Thử ghép vào chuyến đang chạy trước** (tài xế bận trong 15 km, tối đa 5 ứng viên). Chỉ nhận nếu điểm giao hiện có không trễ quá 2 phút và tuyến không dài thêm quá 30 phút. EXPRESS không ghép, luôn là chuyến riêng.
4. **Phần còn lại tìm xe rảnh theo bán kính nới dần:** bắt đầu 3 km, mỗi bước +2 km, tối đa 50 km (EXPRESS tối đa 10 km). Lấy ứng viên từ Redis GEO, lọc qua Fleet (xe, tải, trạng thái KYC), kèm số dư ký quỹ khả dụng của từng tài xế.
5. **Gọi ai-routing giải VRP.** Nếu chưa xếp hết mà còn tài xế chưa xét thì nới bán kính tiếp; giữ kết quả xếp được nhiều kiện nhất.
6. **Tạo chuyến trạng thái OFFERED** gửi cho tài xế, hạn 60 giây.

**Bên trong ai-routing (hình khung to bên phải):**

```
Toạ độ các điểm  ──►  OSRM /table  ──►  ma trận quãng đường + thời gian
                                              │
                                              ▼
                              OR-Tools (VRP lấy–giao, 2 chiều tải:
                              khối lượng + thể tích, ký quỹ, khung giờ)
                              Guided Local Search, giới hạn thời gian
                                              │
                                              ▼
                              Kiểm tra xếp hàng 3D lên thùng xe
                              (không vừa thì loại kiện, giải lại)
```

**Lời nói (khoảng 70 giây):**

> Khi một lô đơn vào điều phối, bước đầu là gom cụm theo điểm lấy hàng trong bán kính 3 km. Sau đó hệ thống thử ghép vào những chuyến đang chạy gần đó trước, vì ghép được thì tiết kiệm một chuyến xe. Chỉ ghép khi các điểm giao có sẵn không bị trễ quá 2 phút.
>
> Phần còn lại tìm xe rảnh. Em bắt đầu ở bán kính 3 km, mỗi vòng nới thêm 2 km, tối đa 50 km. Ứng viên lấy từ Redis GEO, lọc lại bằng Fleet, và đã tính cả số dư ký quỹ của từng tài xế để không chào chuyến mà tài xế không đủ tiền nhận.
>
> Danh sách xe rồi được đưa sang ai-routing. Ở đó khoảng cách không tính theo đường chim bay mà lấy từ OSRM tự host: một lần gọi `table` trả về ma trận quãng đường và thời gian giữa mọi điểm. OR-Tools giải bài toán lấy–giao với ràng buộc tải trọng, thể tích, khung giờ, rồi kết quả còn được kiểm tra xếp hàng 3D vào thùng xe.

**Ghi chú kỹ thuật cho phần hỏi đáp:**
- Thời gian giải của OR-Tools không cố định: **100 ms mỗi điểm dừng, kẹp trong 300 ms – 3 giây**. Nếu đang có bài khác xếp hàng chờ thì trần giảm xuống **1 giây** để hàng chờ chạy nhanh hơn. Trước đây cố định 3 giây nên bài 1 đơn cũng tốn 3 giây CPU.
- Mỗi lúc chỉ giải **một bài** (semaphore = 1) để không tràn RAM. Hàng chờ tối đa 2 bài, chờ quá 20 giây thì trả **503**; dispatcher hiểu đó là "bận" và để đơn lại cho lượt nhặt 20 giây.
- Tối đa 40 xe rảnh vào một bài, mỗi đơn giữ 6 xe rảnh gần nhất. Con số này xuất phát từ lỗi OOM-kill container khi 200 xe + 40 đơn vào cùng một mô hình (kiểm thử tải 11/11).
- Kết quả dùng nguồn nào được ghi lại trong `provenance` (engine, `distanceSource`, `durationSource`), nên có thể kiểm chứng sau.

---

## Slide 3 — Dự phòng nhiều tầng: hệ thống hỏng một mắt vẫn ra được chuyến

**Tiêu đề slide:** "Mỗi mắt xích có một phương án lùi, đơn không bao giờ bị bỏ quên"

**Hình:** 4 hàng, mỗi hàng "Khi nào hỏng → Thay bằng gì".

| Tầng | Khi hỏng | Phương án lùi |
|---|---|---|
| 1. Bản đồ | OSRM lỗi, hoặc toạ độ ngoài vùng bản đồ TP.HCM | Ma trận **haversine** (đường chim bay), tốc độ **30 km/h** để ước thời gian. Báo giá: chờ OSRM tối đa 1,5 giây rồi dùng quãng đường ước tính; ngoài vùng thì hỏi Mapbox |
| 2. Bộ giải | OR-Tools không có, báo lỗi, hoặc không tìm ra nghiệm | **Heuristic tự viết**: dựng nghiệm đầu bằng chèn regret-2, cải thiện bằng LNS (phá và dựng lại), sắp lại tuyến ≤ 12 điểm bằng A\* chính xác (tuyến dài hơn dùng or-opt) |
| 3. Dịch vụ giải | ai-routing quá tải (503) hoặc không kết nối được | Dispatcher **không loại đơn**: đơn giữ `CREATED`, cron 20 giây nhặt lại theo backoff 20→300 giây |
| 4. Tài xế | Không nhận trong 60 giây, từ chối, hoặc huỷ | Chào lại cho xe khác, **tối đa 3 lần**; tài xế vừa từ chối bị loại **15 phút** để không bị chào lại ngay |

**Lời nói (khoảng 60 giây):**

> Phần em tự hào nhất là hệ thống không có điểm chết duy nhất. Nếu OSRM lỗi, ma trận chuyển sang đường chim bay với tốc độ 30 km/h, kết quả kém chính xác hơn nhưng vẫn ra chuyến. Nếu OR-Tools không giải được, ai-routing chuyển sang bộ giải dự phòng nhóm tự viết: chèn theo regret, cải thiện bằng LNS, và sắp lại thứ tự điểm dừng bằng A\*. Nhóm đã so sánh với OR-Tools: tổng quãng đường của bộ dự phòng chỉ lớn hơn từ 0 đến 16%.
>
> Nếu cả dịch vụ ai-routing quá tải, dispatcher không vứt đơn mà để nó ở trạng thái chờ, và bộ định thời nhặt lại với khoảng chờ tăng dần. Cuối cùng, nếu tài xế không nhận thì chào lại cho người khác, tối đa ba lần.
>
> Mỗi kết quả đều ghi rõ do OR-Tools hay heuristic tạo ra, dùng ma trận OSRM hay haversine, nên khi có chuyện ta biết nó đã chạy bằng đường nào.

---

## Những chỗ cần kiểm lại trước khi đọc

- **"Lớn hơn 0 đến 16%"**: lấy từ ghi chú của tôi (tỷ lệ km so OR-Tools 1,00–1,16, 24/11). Hãy mở lại kết quả benchmark (`benchmarks/vrp`, `ThucNghiem_VRP.tex`) và dùng đúng con số trong bài báo/báo cáo, vì chúng phải khớp nhau. Cũng nhớ rằng đây là dữ liệu mô phỏng.
- **Lỗi đã biết**: OR-Tools trả `NO_SOLUTION` khi xe có điểm giao dở dang; lúc đó đi bằng nhánh dự phòng. Nếu hội đồng hỏi, đây là câu trả lời thật, không cần giấu.
- Khi quay demo, nếu muốn **chứng minh nhánh dự phòng**, tắt container OSRM hoặc đặt `ORTOOLS` không khả dụng rồi tạo một đơn, và chỉ ra `provenance` trong phản hồi.
- Thời lượng 3 slide này khoảng 3 phút lời nói; nếu video chỉ có 10 phút thì cắt bảng bộ định thời ở slide 1 còn 4 dòng (5 s, 15 s, 20 s, 5 phút).
