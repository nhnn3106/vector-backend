package fit.iuh.se.orderservice.contract;

import com.fasterxml.jackson.databind.JsonNode;
import fit.iuh.se.orderservice.dto.event.OrderCreatedEvent;
import fit.iuh.se.orderservice.dto.event.OrderDeliveredEvent;
import fit.iuh.se.orderservice.dto.event.OrderReturnedEvent;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Hợp đồng bên PHÁT của order-service. Mẫu ở contracts/events/; bên nhận
 * (payment-service, dispatcher-service) có test đọc cùng mẫu đó.
 *
 * Cách làm: đọc mẫu vào DTO phát, rồi serialize lại bằng bộ chuyển đổi RabbitMQ
 * thật và so hình dạng với mẫu. DTO thiếu field của mẫu, hoặc thêm field mà mẫu
 * chưa có, đều làm test đỏ.
 */
class OrderEventContractTest {

    private void assertPublishesSampleShape(String routingKey, Class<?> dtoType) throws Exception {
        JsonNode sample = ContractSamples.tree(routingKey);
        Object event = ContractSamples.receive(ContractSamples.raw(routingKey), dtoType);

        JsonNode wire = ContractSamples.publish(event);

        assertThat(ContractSamples.shapeDiff(routingKey, sample, wire)).isEmpty();
        // Không field nào của mẫu được rơi thành null khi đi một vòng qua DTO.
        sample.fieldNames().forEachRemaining(name ->
                assertThat(wire.get(name).isNull()).as("%s.%s", routingKey, name).isFalse());
    }

    @Test
    void orderDelivered_publishesSampleShape() throws Exception {
        assertPublishesSampleShape("order.delivered", OrderDeliveredEvent.class);
    }

    @Test
    void orderReturned_publishesSampleShape() throws Exception {
        assertPublishesSampleShape("order.returned", OrderReturnedEvent.class);
    }

    @Test
    void orderCreated_publishesSampleShape() throws Exception {
        assertPublishesSampleShape("order.created", OrderCreatedEvent.class);
    }

    @Test
    void orderDelivered_dateTimeIsSerializedByJavaTimeModule() throws Exception {
        OrderDeliveredEvent event = ContractSamples.receive(ContractSamples.raw("order.delivered"), OrderDeliveredEvent.class);

        // Thiếu jackson-datatype-jsr310 thì dòng này ném lỗi và payment bỏ mọi order.delivered.
        assertThat(event.getDeliveredAt()).isEqualTo(LocalDateTime.of(2026, 11, 20, 9, 30, 15));
        JsonNode wire = ContractSamples.publish(event);
        // Dạng trên dây hiện tại là mảng [năm, tháng, ngày, giờ, phút, giây] (không đổi ở MT này).
        assertThat(wire.get("deliveredAt").isArray()).isTrue();
        assertThat(wire.get("deliveredAt")).hasSize(6);
    }

    @Test
    void orderCreated_carriesShipmentUnitsWithPerUnitFields() throws Exception {
        OrderCreatedEvent event = ContractSamples.receive(ContractSamples.raw("order.created"), OrderCreatedEvent.class);

        assertThat(event.getEnterpriseId()).isNotNull();
        assertThat(event.getShipmentUnits()).hasSize(1);
        assertThat(event.getShipmentUnits().get(0).getItemName()).isEqualTo("Thung sach");
        assertThat(event.getShipmentUnits().get(0).getDeclaredValue()).isEqualByComparingTo("1500000.00");
        assertThat(List.of(event.getServiceType().name(), event.getPriorityType().name()))
                .containsExactly("STANDARD", "NORMAL");
    }
}
