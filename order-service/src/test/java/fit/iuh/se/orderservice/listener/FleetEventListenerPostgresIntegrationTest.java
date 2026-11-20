package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.entities.Order;
import fit.iuh.se.orderservice.entities.OrderHistory;
import fit.iuh.se.orderservice.entities.ShipmentUnit;
import fit.iuh.se.orderservice.enums.OrderStatus;
import fit.iuh.se.orderservice.enums.ShipmentUnitStatus;
import fit.iuh.se.orderservice.publisher.OrderEventPublisher;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitHandoffRepository;
import fit.iuh.se.orderservice.repositories.ShipmentUnitRepository;
import fit.iuh.se.orderservice.service.DriverEscrowService;
import fit.iuh.se.orderservice.service.DeliveryOutcomeService;
import fit.iuh.se.orderservice.service.TierService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import fit.iuh.se.orderservice.realtime.OrderRealtimeNotifier;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@org.testcontainers.junit.jupiter.Testcontainers
class FleetEventListenerPostgresIntegrationTest {

    @org.testcontainers.junit.jupiter.Container
    static final org.testcontainers.containers.PostgreSQLContainer<?> POSTGRES =
            new org.testcontainers.containers.PostgreSQLContainer<>("postgres:16-alpine");

    @Mock private OrderRepository orderRepository;
    @Mock private OrderHistoryRepository orderHistoryRepository;
    @Mock private ShipmentUnitRepository shipmentUnitRepository;
    @Mock private RestTemplate restTemplate;
    @Mock private OrderEventPublisher orderEventPublisher;
    @Mock private DriverEscrowService driverEscrowService;
    @Mock private DeliveryOutcomeService deliveryOutcomeService;
    @Mock private TierService tierService;
    @Mock private ShipmentUnitHandoffRepository shipmentUnitHandoffRepository;
    @Mock private OrderRealtimeNotifier orderRealtimeNotifier;

    private JdbcTemplate realJdbcTemplate;
    private FleetEventListener listener;
    private final List<UUID> trackedEventIds = new ArrayList<>();

    @BeforeEach
    void setUp() {
        String dbUrl = System.getenv().getOrDefault(
                "ORDER_TEST_DATABASE_URL",
                POSTGRES.getJdbcUrl()
        );
        DriverManagerDataSource dataSource = new DriverManagerDataSource();
        dataSource.setDriverClassName("org.postgresql.Driver");
        dataSource.setUrl(dbUrl);
        dataSource.setUsername(System.getenv().getOrDefault("ORDER_TEST_DB_USER", POSTGRES.getUsername()));
        dataSource.setPassword(System.getenv().getOrDefault("ORDER_TEST_DB_PASSWORD", POSTGRES.getPassword()));
        realJdbcTemplate = new JdbcTemplate(dataSource);

        realJdbcTemplate.execute(
                "CREATE TABLE IF NOT EXISTS processed_task_status_events (" +
                "event_id uuid PRIMARY KEY, " +
                "processed_at timestamptz NOT NULL DEFAULT now())"
        );

        listener = new FleetEventListener(
                orderRepository,
                orderHistoryRepository,
                shipmentUnitRepository,
                fit.iuh.se.orderservice.client.TestGateways.payment(restTemplate, "http://payment"),
                orderEventPublisher,
                driverEscrowService,
                realJdbcTemplate,
                deliveryOutcomeService,
                tierService,
                shipmentUnitHandoffRepository,
                orderRealtimeNotifier
        );
    }

    @AfterEach
    void cleanUp() {
        for (UUID eventId : trackedEventIds) {
            realJdbcTemplate.update("DELETE FROM processed_task_status_events WHERE event_id = ?", eventId);
        }
    }

    @Test
    void realPostgresDedupReplayedEventAcrossRedeliveries() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();
        trackedEventIds.add(eventId);

        Order order = order(orderId, OrderStatus.ASSIGNED, unitId, ShipmentUnitStatus.ASSIGNED);
        TaskStatusChangedEvent event = event(orderId, unitId, "PICKUP", "IN_PROGRESS");
        event.setEventId(eventId);

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());

        // Delivery 1
        listener.handleTaskStatusChanged(event);

        // Verify row exists in real PostgreSQL table
        Integer count = realJdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM processed_task_status_events WHERE event_id = ?",
                Integer.class,
                eventId
        );
        assertEquals(1, count);

        // Delivery 2: exact duplicate delivery (crash window or broker redelivery)
        listener.handleTaskStatusChanged(event);

        // Delivery 3: another retry
        listener.handleTaskStatusChanged(event);

        // Must still have exactly 1 record in postgres
        Integer finalCount = realJdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM processed_task_status_events WHERE event_id = ?",
                Integer.class,
                eventId
        );
        assertEquals(1, finalCount);

        // Order history and transition saved only ONCE
        verify(orderHistoryRepository, times(1)).save(any(OrderHistory.class));
        verify(shipmentUnitRepository, times(1)).saveAll(any());
    }

    @Test
    void legacyEventWithoutEventIdStillProcessesThroughLifecycleGuard() {
        UUID orderId = UUID.randomUUID();
        UUID unitId = UUID.randomUUID();

        Order order = order(orderId, OrderStatus.ASSIGNED, unitId, ShipmentUnitStatus.ASSIGNED);
        TaskStatusChangedEvent legacyEvent = event(orderId, unitId, "PICKUP", "IN_PROGRESS");
        legacyEvent.setEventId(null); // legacy: no eventId

        when(orderRepository.findById(orderId)).thenReturn(Optional.of(order));
        when(shipmentUnitRepository.findByIdIn(List.of(unitId))).thenReturn(order.getShipmentUnits());
        when(shipmentUnitRepository.findByOrderId(orderId)).thenReturn(order.getShipmentUnits());

        listener.handleTaskStatusChanged(legacyEvent);

        verify(orderHistoryRepository, times(1)).save(any(OrderHistory.class));
        verify(shipmentUnitRepository, times(1)).saveAll(any());
    }

    private Order order(UUID orderId, OrderStatus orderStatus, UUID unitId, ShipmentUnitStatus unitStatus) {
        Order order = Order.builder().id(orderId).status(orderStatus).shipmentUnits(new ArrayList<>()).build();
        ShipmentUnit unit = ShipmentUnit.builder().id(unitId).unitCode("UNIT-001").status(unitStatus).build();
        unit.setOrder(order);
        order.getShipmentUnits().add(unit);
        return order;
    }

    private TaskStatusChangedEvent event(UUID orderId, UUID unitId, String taskType, String status) {
        return TaskStatusChangedEvent.builder()
                .taskId(UUID.randomUUID())
                .orderId(orderId)
                .shipmentUnitIds(List.of(unitId))
                .driverId(UUID.randomUUID())
                .taskType(taskType)
                .newStatus(status)
                .build();
    }
}
