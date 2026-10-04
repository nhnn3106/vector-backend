package fit.iuh.se.orderservice.mapper;

import com.fasterxml.jackson.databind.ObjectMapper;
import fit.iuh.se.orderservice.dto.response.OrderHistoryResponse;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.enums.OrderStatus;
import org.junit.jupiter.api.Test;
import org.mapstruct.factory.Mappers;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class OrderHistoryMapperTest {

    private final OrderHistoryMapper mapper = Mappers.getMapper(OrderHistoryMapper.class);

    @Test
    void mapsAndSerializesSourceEventMetadata() throws Exception {
        UUID sourceEventId = UUID.randomUUID();
        UUID taskId = UUID.randomUUID();
        OrderHistory history = OrderHistory.builder()
                .status(OrderStatus.PICKING_UP)
                .sourceEventId(sourceEventId)
                .sourceEventType("task.status.changed")
                .taskId(taskId)
                .taskType("PICKUP")
                .taskStatus("ARRIVED")
                .previousTaskStatus("IN_PROGRESS")
                .build();

        OrderHistoryResponse response = mapper.toResponse(history);

        assertEquals(sourceEventId, response.getSourceEventId());
        assertEquals("task.status.changed", response.getSourceEventType());
        assertEquals(taskId, response.getTaskId());
        assertEquals("PICKUP", response.getTaskType());
        assertEquals("ARRIVED", response.getTaskStatus());
        assertEquals("IN_PROGRESS", response.getPreviousTaskStatus());

        String json = new ObjectMapper().findAndRegisterModules().writeValueAsString(response);
        assertTrue(json.contains("\"sourceEventId\":\"" + sourceEventId + "\""));
        assertTrue(json.contains("\"sourceEventType\":\"task.status.changed\""));
        assertTrue(json.contains("\"taskId\":\"" + taskId + "\""));
        assertTrue(json.contains("\"taskType\":\"PICKUP\""));
        assertTrue(json.contains("\"taskStatus\":\"ARRIVED\""));
        assertTrue(json.contains("\"previousTaskStatus\":\"IN_PROGRESS\""));
    }

    @Test
    void mapsLegacyHistoryWithNullMetadataSafely() {
        OrderHistoryResponse response = mapper.toResponse(OrderHistory.builder()
                .status(OrderStatus.CREATED)
                .description("Legacy history")
                .build());

        assertEquals("Legacy history", response.getDescription());
        assertNull(response.getSourceEventId());
        assertNull(response.getSourceEventType());
        assertNull(response.getTaskId());
        assertNull(response.getTaskType());
        assertNull(response.getTaskStatus());
        assertNull(response.getPreviousTaskStatus());
    }
}
