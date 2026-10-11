package fit.iuh.se.orderservice.listener;

import fit.iuh.se.orderservice.dto.event.TaskStatusChangedEvent;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.when;

/**
 * Huỷ đơn và event trạng thái điểm dừng của cùng đơn phải chạy nối tiếp: trước
 * đây event "bắt đầu lấy hàng" tới ngay sau lệnh huỷ đọc kiện chưa huỷ rồi ghi
 * đè, đơn CANCELED quay về PICKING_UP.
 */
@ExtendWith(MockitoExtension.class)
@org.testcontainers.junit.jupiter.Testcontainers
class OrderStatusChangeLockTest {

    @org.testcontainers.junit.jupiter.Container
    static final org.testcontainers.containers.PostgreSQLContainer<?> POSTGRES =
            new org.testcontainers.containers.PostgreSQLContainer<>("postgres:16-alpine");

    @Mock private OrderRepository orderRepository;
    @InjectMocks private FleetEventListener listener;

    @Test
    void taskEventLocksTheOrderBeforeReadingIt() {
        UUID orderId = UUID.randomUUID();
        TaskStatusChangedEvent event = new TaskStatusChangedEvent();
        event.setOrderId(orderId);
        event.setTaskType("PICKUP");
        event.setNewStatus("IN_PROGRESS");
        when(orderRepository.findById(orderId)).thenReturn(Optional.empty());

        listener.handleTaskStatusChanged(event);

        InOrder order = inOrder(orderRepository);
        order.verify(orderRepository).lockForStatusChange(orderId);
        order.verify(orderRepository).findById(orderId);
    }

    @Test
    void lockSerialisesStatusChangesButNotForeignKeyInserts() throws Exception {
        String sql = OrderRepository.LOCK_FOR_STATUS_CHANGE_SQL.replace(":id", "?");
        UUID orderId = UUID.randomUUID();
        try (Connection setup = connect()) {
            try (Statement st = setup.createStatement()) {
                st.execute("CREATE TABLE IF NOT EXISTS orders (id uuid PRIMARY KEY)");
                st.execute("CREATE TABLE IF NOT EXISTS order_children (id serial PRIMARY KEY, order_id uuid REFERENCES orders(id))");
            }
            try (PreparedStatement ps = setup.prepareStatement("INSERT INTO orders (id) VALUES (?)")) {
                ps.setObject(1, orderId);
                ps.executeUpdate();
            }
        }

        try (Connection cancel = connect(); Connection event = connect(); Connection child = connect()) {
            cancel.setAutoCommit(false);
            event.setAutoCommit(false);
            child.setAutoCommit(false);
            assertEquals(1, lock(cancel, sql, orderId));

            try (Statement st = event.createStatement()) {
                st.execute("SET lock_timeout = '500ms'");
            }
            SQLException blocked = assertThrows(SQLException.class, () -> lock(event, sql, orderId));
            assertEquals("55P03", blocked.getSQLState()); // lock_not_available
            event.rollback();

            // e.g. cancellation_requests written in its own transaction while the order is locked
            try (Statement st = child.createStatement()) {
                st.execute("SET lock_timeout = '500ms'");
            }
            assertDoesNotThrow(() -> {
                try (PreparedStatement ps = child.prepareStatement("INSERT INTO order_children (order_id) VALUES (?)")) {
                    ps.setObject(1, orderId);
                    ps.executeUpdate();
                }
            });
            child.commit();

            cancel.commit();
            assertEquals(1, lock(event, sql, orderId));
            event.commit();
        }
    }

    private static int lock(Connection connection, String sql, UUID orderId) throws SQLException {
        try (PreparedStatement ps = connection.prepareStatement(sql)) {
            ps.setObject(1, orderId);
            try (var rs = ps.executeQuery()) {
                int rows = 0;
                while (rs.next()) rows++;
                return rows;
            }
        }
    }

    private static Connection connect() throws SQLException {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }
}
