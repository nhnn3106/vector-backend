package iuh.fit.se.fleetservice.service;

import iuh.fit.se.fleetservice.dto.event.DriverUserCreatedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverVerifiedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.enums.DriverVerifyStatus;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.data.jpa.test.autoconfigure.DataJpaTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.util.UUID;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;

@DataJpaTest(properties = "spring.jpa.hibernate.ddl-auto=create-drop", showSql = false)
@Import(DriverProjectionService.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@Testcontainers(disabledWithoutDocker = true)
class DriverProjectionServiceTest {
    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    @DynamicPropertySource
    static void databaseProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
    }

    @Autowired private DriverProjectionService service;
    @Autowired private DriversRepository repository;

    @BeforeEach
    void cleanDatabase() {
        repository.deleteAll();
    }

    @Test
    void createdThenVerifiedEndsApproved() {
        UUID userId = UUID.randomUUID();

        assertEquals(DriverProjectionService.ProjectionResult.CREATED, service.applyCreated(created(userId)));
        assertEquals(DriverProjectionService.ProjectionResult.UPDATED, service.applyVerified(verified(userId)));

        Drivers driver = projection(userId);
        assertEquals(DriverVerifyStatus.APPROVED, driver.getVerifyStatus());
        assertEquals("Driver One", driver.getFullName());
        assertEquals(1, repository.count());
    }

    @Test
    void verifiedThenCreatedPreservesApprovalAndFillsMissingProfile() {
        UUID userId = UUID.randomUUID();

        assertEquals(DriverProjectionService.ProjectionResult.CREATED, service.applyVerified(verified(userId)));
        assertEquals(DriverProjectionService.ProjectionResult.PRESERVED_APPROVED,
                service.applyCreated(created(userId)));

        Drivers driver = projection(userId);
        assertEquals(DriverVerifyStatus.APPROVED, driver.getVerifyStatus());
        assertEquals("Driver One", driver.getFullName());
        assertEquals("0900000000", driver.getPhoneNumber());
        assertEquals("B2-123", driver.getLicenseNumber());
        assertEquals(1, repository.count());
    }

    @Test
    void duplicateAndRedeliveredEventsAreIdempotent() {
        UUID userId = UUID.randomUUID();
        DriverUserCreatedEvent created = created(userId);
        DriverVerifiedEvent verified = verified(userId);

        service.applyCreated(created);
        service.applyCreated(created);
        service.applyVerified(verified);
        service.applyVerified(verified);
        service.applyCreated(created);

        assertEquals(1, repository.count());
        assertEquals(DriverVerifyStatus.APPROVED, projection(userId).getVerifyStatus());
    }

    @Test
    void concurrentCreatedAndVerifiedAlwaysEndsApprovedWithoutDuplicates() throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            for (int iteration = 0; iteration < 10; iteration++) {
                UUID userId = UUID.randomUUID();
                CountDownLatch start = new CountDownLatch(1);
                Future<?> created = executor.submit(() -> runAfter(start, () -> service.applyCreated(created(userId))));
                Future<?> verified = executor.submit(() -> runAfter(start, () -> service.applyVerified(verified(userId))));
                start.countDown();
                created.get(10, TimeUnit.SECONDS);
                verified.get(10, TimeUnit.SECONDS);

                Drivers driver = projection(userId);
                assertEquals(DriverVerifyStatus.APPROVED, driver.getVerifyStatus());
                assertEquals("Driver One", driver.getFullName());
            }
        } finally {
            executor.shutdownNow();
            assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS));
        }
        assertEquals(10, repository.count());
    }

    @Test
    void rejectsMalformedEventsWithoutCreatingProjection() {
        assertThrows(IllegalArgumentException.class,
                () -> service.applyCreated(DriverUserCreatedEvent.builder().build()));
        assertThrows(IllegalArgumentException.class,
                () -> service.applyVerified(DriverVerifiedEvent.builder()
                        .userId(UUID.randomUUID()).role("BUSINESS").verifyStatus("APPROVED").build()));
        assertThrows(IllegalArgumentException.class,
                () -> service.applyVerified(DriverVerifiedEvent.builder()
                        .userId(UUID.randomUUID()).role("DRIVER").verifyStatus("PENDING").build()));
        assertEquals(0, repository.count());
    }

    private Drivers projection(UUID userId) {
        return repository.findByUserId(userId).orElseThrow();
    }

    private DriverUserCreatedEvent created(UUID userId) {
        return DriverUserCreatedEvent.builder().userId(userId).email("driver@vector.test")
                .displayName("Driver One").phoneNumber("0900000000")
                .licenseNumber("B2-123").licenseClass("B2").build();
    }

    private DriverVerifiedEvent verified(UUID userId) {
        return DriverVerifiedEvent.builder().userId(userId).driverId(UUID.randomUUID())
                .role("DRIVER").verifyStatus("APPROVED").build();
    }

    private void runAfter(CountDownLatch start, Runnable action) {
        try {
            assertTrue(start.await(5, TimeUnit.SECONDS));
            action.run();
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(exception);
        }
    }
}
