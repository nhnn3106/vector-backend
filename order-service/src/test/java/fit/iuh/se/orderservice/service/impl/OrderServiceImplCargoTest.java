package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.event.ShipmentUnitDispatchDto;
import fit.iuh.se.orderservice.dto.request.CreateOrderItemRequest;
import fit.iuh.se.orderservice.dto.request.CreateOrderRequest;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderItem;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import fit.iuh.se.orderservice.exception.BadRequestException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.Arrays;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;

/** Hàng đặc thù (PLAN_XeChuyenDung_HangDacThu.md, Phase 1). */
@ExtendWith(MockitoExtension.class)
class OrderServiceImplCargoTest {
    @InjectMocks private OrderServiceImpl service;

    private static CreateOrderRequest requestWith(TemperatureRequirement... temperatures) {
        CreateOrderRequest request = new CreateOrderRequest();
        request.setItems(Arrays.stream(temperatures)
                .map(t -> CreateOrderItemRequest.builder().itemName("Kiện").temperatureRequirement(t).build())
                .toList());
        return request;
    }

    @Test
    void rejectsOrderMixingTemperatures() {
        BadRequestException error = assertThrows(BadRequestException.class, () ->
                ReflectionTestUtils.invokeMethod(service, "assertSingleTemperature",
                        requestWith(TemperatureRequirement.FROZEN, TemperatureRequirement.AMBIENT)));
        assertTrue(error.getMessage().startsWith("Một đơn chỉ được có một mức nhiệt độ"), error.getMessage());
    }

    @Test
    void missingTemperatureCountsAsAmbient() {
        // null + AMBIENT là cùng một mức; null + FROZEN thì không.
        assertDoesNotThrow(() -> ReflectionTestUtils.invokeMethod(service, "assertSingleTemperature",
                requestWith(null, TemperatureRequirement.AMBIENT)));
        assertThrows(BadRequestException.class, () -> ReflectionTestUtils.invokeMethod(service,
                "assertSingleTemperature", requestWith(null, TemperatureRequirement.FROZEN)));
    }

    @Test
    void acceptsSingleColdTemperature() {
        assertDoesNotThrow(() -> ReflectionTestUtils.invokeMethod(service, "assertSingleTemperature",
                requestWith(TemperatureRequirement.FROZEN, TemperatureRequirement.FROZEN)));
    }

    @Test
    void fragileItemMustDeclareAValue() {
        CreateOrderRequest request = new CreateOrderRequest();
        request.setItems(List.of(CreateOrderItemRequest.builder().itemName("Bình gốm").isFragile(true).build()));
        BadRequestException error = assertThrows(BadRequestException.class, () ->
                ReflectionTestUtils.invokeMethod(service, "assertFragileItemsDeclareValue", request));
        assertTrue(error.getMessage().startsWith("Kiện hàng dễ vỡ phải khai giá trị"), error.getMessage());

        request.setItems(List.of(CreateOrderItemRequest.builder().itemName("Bình gốm").isFragile(true)
                .declaredValue(new java.math.BigDecimal("500000")).build()));
        assertDoesNotThrow(() -> ReflectionTestUtils.invokeMethod(service, "assertFragileItemsDeclareValue", request));
    }

    @Test
    void itemDefaultsToOrdinaryCargoOnPersist() {
        OrderItem item = OrderItem.builder().itemName("Kiện").build();
        ReflectionTestUtils.invokeMethod(item, "applyCargoDefaults");
        assertEquals(TemperatureRequirement.AMBIENT, item.getTemperatureRequirement());
        assertEquals(Boolean.FALSE, item.getKeepUpright());
    }

    @Test
    void dispatchEventCarriesCargoFlags() {
        OrderItem item = OrderItem.builder().id(UUID.randomUUID()).itemName("Kem")
                .isFragile(true).keepUpright(true).temperatureRequirement(TemperatureRequirement.FROZEN).build();
        OrderItem legacy = OrderItem.builder().id(UUID.randomUUID()).itemName("Cũ").build();
        Order order = new Order();
        order.setShipmentUnits(List.of(
                ShipmentUnit.builder().id(UUID.randomUUID()).orderItem(item).build(),
                ShipmentUnit.builder().id(UUID.randomUUID()).orderItem(legacy).build()));

        List<ShipmentUnitDispatchDto> dtos = ReflectionTestUtils.invokeMethod(service, "toShipmentUnitDispatchDtos", order);

        assertNotNull(dtos);
        assertEquals(Boolean.TRUE, dtos.get(0).getFragile());
        assertEquals(Boolean.TRUE, dtos.get(0).getKeepUpright());
        assertEquals(TemperatureRequirement.FROZEN, dtos.get(0).getTemperatureRequirement());
        // Món cũ (cột null) đi ra như hàng thường.
        assertEquals(Boolean.FALSE, dtos.get(1).getKeepUpright());
        assertEquals(TemperatureRequirement.AMBIENT, dtos.get(1).getTemperatureRequirement());
    }
}
