package fit.iuh.se.orderservice.geo;

import fit.iuh.se.orderservice.entities.OrderContact;
import fit.iuh.se.orderservice.repositories.OrderContactRepository;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Slice;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.UUID;

/**
 * Gắn quận cho các đơn tạo trước khi có DistrictLocator. Chạy mỗi lần khởi
 * động nhưng chỉ đụng tới liên hệ còn thiếu quận, nên sau lần đầu gần như
 * không tốn gì. Điểm nằm ngoài dữ liệu ranh giới sẽ vẫn null và được bỏ qua
 * trong cùng lượt chạy (không lặp vô hạn).
 */
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "geo.backfill.enabled", havingValue = "true", matchIfMissing = true)
public class OrderAreaBackfill implements ApplicationRunner {

    private static final int BATCH = 200;

    private final OrderContactRepository orderContactRepository;
    private final OrderAreaTagger orderAreaTagger;
    private final TransactionTemplate transactionTemplate;

    @Override
    public void run(ApplicationArguments args) {
        try {
            int tagged = backfill();
            if (tagged > 0) {
                log.info("Tagged district/province for {} existing order contacts", tagged);
            }
        } catch (RuntimeException ex) {
            // Không được làm service chết chỉ vì bước bổ sung dữ liệu báo cáo.
            log.error("District backfill failed; reports may show untagged orders", ex);
        }
    }

    int backfill() {
        // Phân trang theo khoá (id > after): điểm ngoài vùng dữ liệu vẫn null sau
        // khi tag nên truy vấn "trang đầu" sẽ trả lại chúng mãi mãi.
        // Postgres so UUID theo byte KHÔNG dấu: mốc nhỏ nhất là 00000000-..., không phải Long.MIN_VALUE.
        UUID after = new UUID(0L, 0L);
        int tagged = 0;
        while (true) {
            UUID from = after;
            Batch batch = transactionTemplate.execute(status -> {
                Slice<OrderContact> slice = orderContactRepository.findUntaggedAfter(from, PageRequest.of(0, BATCH));
                int changed = 0;
                UUID last = null;
                for (OrderContact contact : slice) {
                    if (orderAreaTagger.tag(contact)) changed++;
                    last = contact.getId();
                }
                return new Batch(changed, last, slice.hasNext());
            });
            if (batch == null || batch.last() == null) return tagged;
            tagged += batch.changed();
            if (!batch.hasNext()) return tagged;
            after = batch.last();
        }
    }

    private record Batch(int changed, UUID last, boolean hasNext) {
    }
}
