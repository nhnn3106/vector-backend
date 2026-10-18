package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.client.LastKnownLocationClient;
import iuh.fit.se.fleetservice.client.LastKnownLocationClient.LastKnownLocation;
import iuh.fit.se.fleetservice.dto.event.AccidentConfirmedEvent;
import iuh.fit.se.fleetservice.dto.incidents.IncidentCreateRequest;
import iuh.fit.se.fleetservice.dto.incidents.IncidentsStatusUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.Incidents;
import iuh.fit.se.fleetservice.entity.Tasks;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.IncidentStatus;
import iuh.fit.se.fleetservice.enums.IncidentType;
import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.mapper.IncidentMapper;
import iuh.fit.se.fleetservice.publisher.FleetEventPublisher;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.IncidentsRepository;
import iuh.fit.se.fleetservice.repository.TasksRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Hỏng xe dùng chung luồng tai nạn; báo thiếu GPS thì lấy vị trí cuối của tài xế. */
@ExtendWith(MockitoExtension.class)
class IncidentsServiceImplBreakdownTest {

    @Mock private IncidentsRepository incidentsRepository;
    @Mock private DriversRepository driversRepository;
    @Mock private VehiclesRepository vehiclesRepository;
    @Mock private TasksRepository tasksRepository;
    @Mock private IncidentMapper incidentMapper;
    @Mock private FleetEventPublisher fleetEventPublisher;
    @Mock private LastKnownLocationClient lastKnownLocationClient;
    @InjectMocks private IncidentsServiceImpl service;

    private Drivers driver;
    private Vehicles vehicle;
    private final UUID orderId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        vehicle = new Vehicles();
        vehicle.setId(UUID.randomUUID());
        vehicle.setStatus(VehicleStatus.ACTIVE);
        vehicle.setPlateNumber("51D-DEMO-02");

        driver = new Drivers();
        driver.setId(UUID.randomUUID());
        driver.setStatus(DriverStatus.BUSY);
        driver.setCurrentVehicleId(vehicle.getId());
        driver.setFullName("Tài xế A");

        Tasks task = new Tasks();
        task.setId(UUID.randomUUID());
        task.setOrderId(orderId);

        lenient().when(driversRepository.findById(driver.getId())).thenReturn(Optional.of(driver));
        lenient().when(vehiclesRepository.findById(vehicle.getId())).thenReturn(Optional.of(vehicle));
        lenient().when(tasksRepository.findByDriverIdAndStatusNotIn(eq(driver.getId()), anyList())).thenReturn(List.of(task));
        lenient().when(incidentsRepository.save(any(Incidents.class))).thenAnswer(invocation -> invocation.getArgument(0));
        lenient().when(incidentMapper.toEntity(any(), any(), any(), any())).thenAnswer(invocation -> {
            IncidentCreateRequest request = invocation.getArgument(0);
            return Incidents.builder()
                    .driver(invocation.getArgument(1))
                    .task(invocation.getArgument(2))
                    .vehicle(invocation.getArgument(3))
                    .incidentType(request.getIncidentType())
                    .description(request.getDescription())
                    .lat(request.getLat())
                    .lng(request.getLng())
                    .evidenceImages(request.getEvidenceImages())
                    .build();
        });
    }

    private IncidentCreateRequest report(IncidentType type, Double lat, Double lng) {
        IncidentCreateRequest request = new IncidentCreateRequest();
        request.setDriverId(driver.getId());
        request.setIncidentType(type);
        request.setDescription("Xe chết máy giữa đường");
        request.setEvidenceImages("https://example.test/a.jpg");
        request.setLat(lat);
        request.setLng(lng);
        return request;
    }

    private AccidentConfirmedEvent publishedEvent() {
        ArgumentCaptor<AccidentConfirmedEvent> captor = ArgumentCaptor.forClass(AccidentConfirmedEvent.class);
        verify(fleetEventPublisher).publishAccidentConfirmed(captor.capture());
        return captor.getValue();
    }

    @Test
    void aBreakdownGoesThroughTheAccidentFlowWithItsOwnLabel() {
        service.create(report(IncidentType.BREAKDOWN, 10.78, 106.705));

        assertEquals(DriverStatus.INCIDENT, driver.getStatus());
        assertEquals(VehicleStatus.BROKEN, vehicle.getStatus());
        AccidentConfirmedEvent event = publishedEvent();
        assertEquals("BREAKDOWN", event.getIncidentType());
        assertEquals("REPORTED", event.getLocationSource());
        assertEquals(10.78, event.getLat());
        assertEquals(List.of(orderId), event.getOrderIds());
        verify(lastKnownLocationClient, never()).find(any());
    }

    @Test
    void aReportWithoutGpsUsesTheDriversLastKnownFix() {
        when(lastKnownLocationClient.find(driver.getId())).thenReturn(Optional.of(
                new LastKnownLocation(10.7801, 106.7049, Instant.parse("2026-10-18T03:15:00Z"), "HISTORY")));

        service.create(report(IncidentType.ACCIDENT, null, null));

        AccidentConfirmedEvent event = publishedEvent();
        assertEquals(10.7801, event.getLat());
        assertEquals(106.7049, event.getLng());
        assertEquals("HISTORY", event.getLocationSource());
        assertTrue(event.getDescription().contains("vị trí cuối của tài xế lúc 10:15 18/10"), event.getDescription());
    }

    @Test
    void withNoLocationAtAllTheAccidentIsStillDeclaredWithoutCoordinates() {
        when(lastKnownLocationClient.find(driver.getId())).thenReturn(Optional.empty());

        service.create(report(IncidentType.BREAKDOWN, null, null));

        AccidentConfirmedEvent event = publishedEvent();
        assertNull(event.getLat());
        assertNull(event.getLocationSource());
        assertTrue(event.getDescription().contains("nhập điểm bàn giao"), event.getDescription());
        assertEquals(DriverStatus.INCIDENT, driver.getStatus());
    }

    @Test
    void driversCannotReportSystemOnlyIncidentTypes() {
        assertThrows(BusinessRuleViolationException.class,
                () -> service.create(report(IncidentType.NETWORK_ISSUE, 10.78, 106.7)));
        verify(fleetEventPublisher, never()).publishAccidentConfirmed(any());
    }

    @Test
    void resolvingABreakdownFreesTheDriverAndVehicle() {
        driver.setStatus(DriverStatus.INCIDENT);
        vehicle.setStatus(VehicleStatus.BROKEN);
        Incidents incident = Incidents.builder().id(UUID.randomUUID()).driver(driver).vehicle(vehicle)
                .incidentType(IncidentType.BREAKDOWN).status(IncidentStatus.PROCESSING).build();
        when(incidentsRepository.findById(incident.getId())).thenReturn(Optional.of(incident));
        IncidentsStatusUpdateRequest request = new IncidentsStatusUpdateRequest();
        request.setIncidentStatus(IncidentStatus.RESOLVED);

        service.updateStatus(incident.getId(), request);

        assertEquals(DriverStatus.OFFLINE, driver.getStatus());
        assertEquals(VehicleStatus.ACTIVE, vehicle.getStatus());
    }
}
