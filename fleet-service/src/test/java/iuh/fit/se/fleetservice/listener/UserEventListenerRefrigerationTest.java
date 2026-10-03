package iuh.fit.se.fleetservice.listener;

import iuh.fit.se.fleetservice.config.DemoFleetFixture;
import iuh.fit.se.fleetservice.dto.event.DriverDocumentSubmittedEvent;
import iuh.fit.se.fleetservice.dto.event.DriverVerifiedEvent;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleCategories;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.Refrigeration;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleCategoryRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.DriverProjectionService;
import iuh.fit.se.fleetservice.service.VehicleCategoryOwnership;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.beans.factory.ObjectProvider;

import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Năng lực lạnh đi từ event iam vào loại xe (PLAN_XeChuyenDung_HangDacThu.md, Phase 2). */
@ExtendWith(MockitoExtension.class)
class UserEventListenerRefrigerationTest {

    @Mock private DriversRepository driversRepository;
    @Mock private VehiclesRepository vehiclesRepository;
    @Mock private VehicleCategoryRepository vehicleCategoryRepository;
    @Mock private ObjectProvider<DemoFleetFixture> demoFleetFixtureProvider;
    @Mock private DriverProjectionService driverProjectionService;

    private UserEventListener listener;
    private final UUID userId = UUID.randomUUID();
    private Drivers driver;
    private Vehicles vehicle;
    private VehicleCategories category;

    @BeforeEach
    void setUp() {
        listener = new UserEventListener(driversRepository, vehiclesRepository, vehicleCategoryRepository,
                demoFleetFixtureProvider, driverProjectionService,
                new VehicleCategoryOwnership(vehiclesRepository, vehicleCategoryRepository));
        category = VehicleCategories.builder().id(UUID.randomUUID()).name("driver-declared-51C")
                .refrigeration(Refrigeration.FROZEN).refrigerationVerified(true).build();
        vehicle = Vehicles.builder().id(UUID.randomUUID()).plateNumber("51C-123.45").vehicleCategories(category).build();
        driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setCurrentVehicleId(vehicle.getId());
        lenient().when(driversRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
        lenient().when(vehiclesRepository.findById(vehicle.getId())).thenReturn(Optional.of(vehicle));
        lenient().when(vehiclesRepository.findByPlateNumber("51C-123.45")).thenReturn(Optional.of(vehicle));
        lenient().when(vehiclesRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void submittedColdVehicleIsRecordedButUnverified() {
        vehicle.setCurrentDriverId(driver.getId());
        listener.handleDriverDocumentSubmitted(DriverDocumentSubmittedEvent.builder()
                .userId(userId).vehiclePlateNumber("51C-123.45").vehicleType("Ô tô tải (bảo ôn)")
                .vehicleRefrigeration("CHILLED").build());

        assertEquals(Refrigeration.CHILLED, category.getRefrigeration());
        assertFalse(category.getRefrigerationVerified());
    }

    @Test
    void declaringOnASharedCategoryDoesNotChangeOtherVehicles() {
        // 3 xe demo dùng chung "Demo Van": khai lại một xe không được đổi hai xe kia.
        category.setRefrigeration(Refrigeration.NONE);
        category.setRefrigerationVerified(false);
        vehicle.setCurrentDriverId(driver.getId());
        when(vehiclesRepository.countByVehicleCategories_Id(category.getId())).thenReturn(3L);
        when(vehicleCategoryRepository.findByName("driver-declared-51C-123.45")).thenReturn(Optional.empty());
        when(vehicleCategoryRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));

        listener.handleDriverDocumentSubmitted(DriverDocumentSubmittedEvent.builder()
                .userId(userId).vehiclePlateNumber("51C-123.45").vehicleType("Ô tô tải (đông lạnh)")
                .vehicleRefrigeration("FROZEN").vehicleMaxWeightKg(2500D).build());

        assertEquals(Refrigeration.NONE, category.getRefrigeration(), "shared category untouched");
        VehicleCategories own = vehicle.getVehicleCategories();
        assertNotSame(category, own);
        assertEquals("driver-declared-51C-123.45", own.getName());
        assertEquals(Refrigeration.FROZEN, own.getRefrigeration());
        assertEquals(2500D, own.getMaxWeight());
    }

    @Test
    void motorbikeIsNotLinkedAsAVehicle() {
        listener.handleDriverDocumentSubmitted(DriverDocumentSubmittedEvent.builder()
                .userId(userId).vehiclePlateNumber("59X1-123.45").vehicleType("Xe máy").build());

        verify(vehiclesRepository, never()).save(any());
        verify(driversRepository).save(driver);
    }

    @Test
    void adminConfirmationVerifiesRefrigeration() {
        category.setRefrigerationVerified(false);
        listener.handleDriverVerifiedEvent(DriverVerifiedEvent.builder()
                .userId(userId).role("DRIVER").verifyStatus("APPROVED").refrigerationVerified(true).build());

        assertTrue(category.getRefrigerationVerified());
        assertEquals(Refrigeration.FROZEN, category.getRefrigeration());
    }

    @Test
    void refusedRefrigerationLeavesTheVehicleOrdinary() {
        listener.handleDriverVerifiedEvent(DriverVerifiedEvent.builder()
                .userId(userId).role("DRIVER").verifyStatus("APPROVED").refrigerationVerified(false).build());
        assertFalse(category.getRefrigerationVerified());
    }

    @Test
    void rejectedProfileTurnsRefrigerationOff() {
        listener.handleDriverVerifiedEvent(DriverVerifiedEvent.builder()
                .userId(userId).role("DRIVER").verifyStatus("REJECTED").build());
        assertFalse(category.getRefrigerationVerified());
    }

    @Test
    void ordinaryVehicleApprovalDoesNotTouchRefrigeration() {
        listener.handleDriverVerifiedEvent(DriverVerifiedEvent.builder()
                .userId(userId).role("DRIVER").verifyStatus("APPROVED").build());
        assertTrue(category.getRefrigerationVerified());
        verify(vehicleCategoryRepository, never()).save(any());
    }
}
