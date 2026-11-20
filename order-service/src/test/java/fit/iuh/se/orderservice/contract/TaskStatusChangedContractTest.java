package fit.iuh.se.orderservice.contract;

import com.fasterxml.jackson.databind.JsonNode;
import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Hợp đồng bên NHẬN của order-service cho task.status.changed (dispatcher-service phát).
 * Cùng mẫu contracts/events/task.status.changed.json với test jest bên dispatcher.
 */
class TaskStatusChangedContractTest {

    @Test
    void sampleDeserializesWithEveryFieldPopulated() throws Exception {
        TaskStatusChangedEvent event = ContractSamples.receive(ContractSamples.raw("task.status.changed"), TaskStatusChangedEvent.class);

        List<String> missing = new ArrayList<>();
        for (Field field : TaskStatusChangedEvent.class.getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers())) {
                continue;
            }
            field.setAccessible(true);
            if (field.get(event) == null) {
                missing.add(field.getName());
            }
        }
        assertThat(missing).as("field của DTO không nhận được giá trị từ mẫu").isEmpty();
    }

    @Test
    void everySampleFieldHasAMatchingDtoField() throws Exception {
        JsonNode sample = ContractSamples.tree("task.status.changed");
        Set<String> dtoFields = Arrays.stream(TaskStatusChangedEvent.class.getDeclaredFields())
                .map(Field::getName).collect(Collectors.toSet());
        List<String> sampleFields = new ArrayList<>();
        sample.fieldNames().forEachRemaining(sampleFields::add);

        assertThat(dtoFields).containsAll(sampleFields);
    }

    @Test
    void isoTimestampsWithZSuffixAreReadAsUtcLocalDateTime() throws Exception {
        TaskStatusChangedEvent event = ContractSamples.receive(ContractSamples.raw("task.status.changed"), TaskStatusChangedEvent.class);

        // dispatcher gửi new Date().toISOString() (có hậu tố Z); order-service lưu giờ UTC.
        assertThat(event.getTimestamp()).isEqualTo(LocalDateTime.of(2026, 11, 20, 9, 30, 15, 123_000_000));
        assertThat(event.getPlannedEtaAt()).isEqualTo(LocalDateTime.of(2026, 11, 20, 9, 0, 0));
    }

    @Test
    void sampleKeepsStatusAndFailureFieldsUsedByFleetEventListener() throws Exception {
        TaskStatusChangedEvent event = ContractSamples.receive(ContractSamples.raw("task.status.changed"), TaskStatusChangedEvent.class);

        assertThat(event.getTaskType()).isEqualTo("DELIVERY");
        assertThat(event.getPreviousStatus()).isEqualTo("ARRIVED");
        assertThat(event.getNewStatus()).isEqualTo("FAILED");
        assertThat(event.getFailureReason()).isEqualTo("RECIPIENT_UNREACHABLE");
        assertThat(event.getShipmentUnitIds()).hasSize(1);
    }
}
