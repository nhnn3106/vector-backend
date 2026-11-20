package fit.iuh.se.paymentservice.contract;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.paymentservice.config.RabbitMQConfig;
import fit.iuh.se.paymentservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.paymentservice.dto.event.OrderReturnedEvent;
import org.junit.jupiter.api.Test;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.support.converter.AbstractJackson2MessageConverter;
import org.springframework.amqp.support.converter.Jackson2JavaTypeMapper;
import org.springframework.amqp.support.converter.MessageConverter;

import java.lang.reflect.Field;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Hợp đồng bên NHẬN của payment-service cho order.delivered / order.returned
 * (order-service phát). Mẫu ở contracts/events/, cùng mẫu với test bên order-service.
 * Đi qua đúng bộ chuyển đổi của RabbitMQConfig: thiếu jsr310 từng làm payment bỏ
 * mọi order.delivered.
 */
class OrderEventContractTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private static final MessageConverter CONVERTER = newConverter();

    private static MessageConverter newConverter() {
        MessageConverter converter = new RabbitMQConfig().jsonMessageConverter();
        ((AbstractJackson2MessageConverter) converter).setTypePrecedence(Jackson2JavaTypeMapper.TypePrecedence.INFERRED);
        return converter;
    }

    private static String raw(String routingKey) throws Exception {
        return Files.readString(Path.of("..", "contracts", "events", routingKey + ".json"), StandardCharsets.UTF_8);
    }

    private static <T> T receive(String json, Class<T> type) {
        MessageProperties props = new MessageProperties();
        props.setContentType(MessageProperties.CONTENT_TYPE_JSON);
        props.setInferredArgumentType(type);
        return type.cast(CONVERTER.fromMessage(new Message(json.getBytes(StandardCharsets.UTF_8), props)));
    }

    private static List<String> sampleFieldsMissingFromDto(String routingKey, Class<?> dto) throws Exception {
        JsonNode sample = MAPPER.readTree(raw(routingKey));
        Set<String> dtoFields = Arrays.stream(dto.getDeclaredFields()).map(Field::getName).collect(Collectors.toSet());
        List<String> missing = new ArrayList<>();
        sample.fieldNames().forEachRemaining(name -> {
            if (!dtoFields.contains(name)) {
                missing.add(name);
            }
        });
        return missing;
    }

    @Test
    void orderDelivered_sampleDeserializes() throws Exception {
        OrderDeliveredEvent event = receive(raw("order.delivered"), OrderDeliveredEvent.class);

        assertThat(event.getOrderId()).isEqualTo("11111111-1111-4111-8111-111111111111");
        assertThat(event.getDriverId()).isEqualTo("22222222-2222-4222-8222-222222222222");
        assertThat(event.getBusinessUserId()).isEqualTo("33333333-3333-4333-8333-333333333333");
        assertThat(event.getFareCollectorDriverId()).isEqualTo("44444444-4444-4444-8444-444444444444");
        assertThat(event.getOrderCode()).isEqualTo("VEC-20261120-0001");
        assertThat(event.getPaymentMethod()).isEqualTo("COD");
        assertThat(event.getServiceType()).isEqualTo("STANDARD");
        assertThat(event.getDeclaredValue()).isEqualByComparingTo(new BigDecimal("1500000.00"));
        assertThat(event.getShippingFee()).isEqualByComparingTo(new BigDecimal("45000.00"));
        assertThat(event.getBaseShippingFee()).isEqualByComparingTo(new BigDecimal("50000.00"));
        assertThat(event.getPlatformFeeRate()).isEqualByComparingTo(new BigDecimal("0.08"));
        assertThat(event.getDeliveredAt()).isEqualTo(LocalDateTime.of(2026, 11, 20, 9, 30, 15));
    }

    @Test
    void orderDelivered_everySampleFieldHasADtoField() throws Exception {
        assertThat(sampleFieldsMissingFromDto("order.delivered", OrderDeliveredEvent.class)).isEmpty();
    }

    @Test
    void orderDelivered_acceptsIsoStringDateTimeToo() throws Exception {
        String json = raw("order.delivered").replaceAll("\"deliveredAt\":\\s*\\[[^\\]]*\\]", "\"deliveredAt\": \"2026-11-20T09:30:15\"");

        OrderDeliveredEvent event = receive(json, OrderDeliveredEvent.class);

        assertThat(event.getDeliveredAt()).isEqualTo(LocalDateTime.of(2026, 11, 20, 9, 30, 15));
    }

    @Test
    void orderDelivered_toleratesFieldsItDoesNotKnow() throws Exception {
        String json = raw("order.delivered").replaceFirst("\\{", "{\"fieldAddedByAFutureVersion\": 1,");

        OrderDeliveredEvent event = receive(json, OrderDeliveredEvent.class);

        assertThat(event.getOrderId()).isNotNull();
    }

    @Test
    void orderReturned_sampleDeserializes() throws Exception {
        OrderReturnedEvent event = receive(raw("order.returned"), OrderReturnedEvent.class);

        assertThat(event.getOrderId()).isEqualTo("11111111-1111-4111-8111-111111111111");
        assertThat(event.getDriverId()).isEqualTo("22222222-2222-4222-8222-222222222222");
        assertThat(event.getBusinessUserId()).isEqualTo("33333333-3333-4333-8333-333333333333");
        assertThat(event.getOrderCode()).isEqualTo("VEC-20261120-0001");
        assertThat(event.getPaymentMethod()).isEqualTo("PREPAID");
        assertThat(event.getServiceType()).isEqualTo("EXPRESS");
        assertThat(event.getDeclaredValue()).isEqualByComparingTo(new BigDecimal("800000.00"));
        assertThat(event.getShippingFee()).isEqualByComparingTo(new BigDecimal("60000.00"));
        assertThat(event.getBaseShippingFee()).isEqualByComparingTo(new BigDecimal("65000.00"));
        assertThat(event.getReturnFee()).isEqualByComparingTo(new BigDecimal("30000.00"));
        assertThat(event.getPlatformFeeRate()).isEqualByComparingTo(new BigDecimal("0.08"));
        assertThat(event.getReturnedAt()).isEqualTo(LocalDateTime.of(2026, 11, 20, 11, 45, 0));
    }

    @Test
    void orderReturned_everySampleFieldHasADtoField() throws Exception {
        assertThat(sampleFieldsMissingFromDto("order.returned", OrderReturnedEvent.class)).isEmpty();
    }
}
