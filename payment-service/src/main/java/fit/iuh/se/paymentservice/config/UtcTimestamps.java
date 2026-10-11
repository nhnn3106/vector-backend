package fit.iuh.se.paymentservice.config;

import org.springframework.boot.jackson.autoconfigure.JsonMapperBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.core.JsonGenerator;
import tools.jackson.databind.SerializationContext;
import tools.jackson.databind.ValueSerializer;
import tools.jackson.databind.module.SimpleModule;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

/**
 * Định dạng thời gian trả ra REST API. Mọi {@code LocalDateTime} của
 * payment-service là giờ UTC (JVM chạy UTC, xem {@code PaymentServiceApplication};
 * cột timestamp ghi bằng giờ đó) nhưng kiểu này không mang múi giờ: trước đây API
 * trả {@code "2026-10-11T15:16:45.925"} và trình duyệt hiểu thành giờ địa phương,
 * nên sổ ví doanh nghiệp và trang admin duyệt rút tiền hiện lệch 7 tiếng (15:16
 * thay vì 22:16, lệnh vừa tạo ghi "7 giờ trước"). Gắn hậu tố {@code Z} cho mọi
 * {@code LocalDateTime} trong JSON — kể cả entity trả thẳng ra ngoài và giá trị
 * trong Map — giống order-service ({@code UtcTimestamps} bên đó).
 *
 * Chỉ áp cho mapper của Spring MVC; message RabbitMQ dùng mapper riêng ở
 * {@link RabbitMQConfig}, định dạng event giữa các service không đổi.
 */
@Configuration
public class UtcTimestamps {
    public static final DateTimeFormatter FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'");

    @Bean
    public JsonMapperBuilderCustomizer utcLocalDateTimeCustomizer() {
        return builder -> builder.addModule(module());
    }

    public static SimpleModule module() {
        return new SimpleModule("payment-utc-timestamps")
                .addSerializer(LocalDateTime.class, new UtcLocalDateTimeSerializer());
    }

    static final class UtcLocalDateTimeSerializer extends ValueSerializer<LocalDateTime> {
        @Override
        public void serialize(LocalDateTime value, JsonGenerator gen, SerializationContext ctxt) {
            gen.writeString(FORMAT.format(value));
        }
    }
}
