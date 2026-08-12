package iuh.fit.se.fleetservice.service.impl;

import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingCreateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingResponse;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingStatusUpdateRequest;
import iuh.fit.se.fleetservice.dto.bookings.VehicleBookingUpdateRequest;
import iuh.fit.se.fleetservice.entity.Drivers;
import iuh.fit.se.fleetservice.entity.VehicleBookings;
import iuh.fit.se.fleetservice.entity.Vehicles;
import iuh.fit.se.fleetservice.enums.DriverStatus;
import iuh.fit.se.fleetservice.enums.VehicleBookingStatus;
import iuh.fit.se.fleetservice.enums.VehicleStatus;
import iuh.fit.se.fleetservice.exception.BusinessRuleViolationException;
import iuh.fit.se.fleetservice.exception.ResourceNotFoundException;
import iuh.fit.se.fleetservice.mapper.VehicleBookingMapper;
import iuh.fit.se.fleetservice.repository.DriversRepository;
import iuh.fit.se.fleetservice.repository.VehicleBookingsRepository;
import iuh.fit.se.fleetservice.repository.VehiclesRepository;
import iuh.fit.se.fleetservice.service.VehicleBookingsService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;

@Service
@Transactional
public class VehicleBookingsServiceImpl implements VehicleBookingsService {

    private static final List<VehicleBookingStatus> ACTIVE_STATUSES = List.of(
            VehicleBookingStatus.BOOKED,
            VehicleBookingStatus.IN_PROGRESS
    );

    private final VehicleBookingsRepository vehicleBookingsRepository;
    private final VehiclesRepository vehiclesRepository;
    private final DriversRepository driversRepository;
    private final VehicleBookingMapper vehicleBookingMapper;

    public VehicleBookingsServiceImpl(VehicleBookingsRepository vehicleBookingsRepository,
                                      VehiclesRepository vehiclesRepository,
                                      DriversRepository driversRepository,
                                      VehicleBookingMapper vehicleBookingMapper) {
        this.vehicleBookingsRepository = vehicleBookingsRepository;
        this.vehiclesRepository = vehiclesRepository;
        this.driversRepository = driversRepository;
        this.vehicleBookingMapper = vehicleBookingMapper;
    }

    @Override
    public VehicleBookingResponse create(VehicleBookingCreateRequest request) {
        validateTimeRange(request.getPlannedStartAt(), request.getPlannedEndAt());

        Vehicles vehicle = getVehicle(request.getVehicleId());
        Drivers driver = getDriver(request.getDriverId());

        validateVehicleAndDriverPair(vehicle, driver);
        validateVehicleStatus(vehicle);
        validateDriverStatus(driver);
        ensureNoOverlap(vehicle.getId(), driver.getId(), request.getPlannedStartAt(), request.getPlannedEndAt(), null);

        String bookingCode = generateBookingCode();
        VehicleBookings booking = vehicleBookingMapper.toEntity(request, vehicle, driver, bookingCode);
        booking.setStatus(VehicleBookingStatus.BOOKED);

        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    public VehicleBookingResponse update(UUID id, VehicleBookingUpdateRequest request) {
        VehicleBookings booking = getBooking(id);
        ensureEditable(booking);

        Vehicles vehicle = request.getVehicleId() != null ? getVehicle(request.getVehicleId()) : booking.getVehicle();
        Drivers driver = request.getDriverId() != null ? getDriver(request.getDriverId()) : booking.getDriver();

        validateVehicleAndDriverPair(vehicle, driver);
        validateVehicleStatus(vehicle);
        validateDriverStatus(driver);

        LocalDateTime startAt = request.getPlannedStartAt() != null ? request.getPlannedStartAt() : booking.getPlannedStartAt();
        LocalDateTime endAt = request.getPlannedEndAt() != null ? request.getPlannedEndAt() : booking.getPlannedEndAt();
        validateTimeRange(startAt, endAt);
        ensureNoOverlap(vehicle.getId(), driver.getId(), startAt, endAt, booking.getId());

        vehicleBookingMapper.updateEntity(booking, request, request.getVehicleId() != null ? vehicle : null, request.getDriverId() != null ? driver : null);
        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    public VehicleBookingResponse updateStatus(UUID id, VehicleBookingStatusUpdateRequest request) {
        VehicleBookings booking = getBooking(id);
        transitionStatus(booking, request.getStatus());
        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    public VehicleBookingResponse startBooking(UUID id) {
        VehicleBookings booking = getBooking(id);
        transitionStatus(booking, VehicleBookingStatus.IN_PROGRESS);
        booking.setActualStartAt(LocalDateTime.now());
        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    public VehicleBookingResponse completeBooking(UUID id) {
        VehicleBookings booking = getBooking(id);
        transitionStatus(booking, VehicleBookingStatus.COMPLETED);
        booking.setActualEndAt(LocalDateTime.now());
        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    public VehicleBookingResponse cancelBooking(UUID id) {
        VehicleBookings booking = getBooking(id);
        if (booking.getStatus() == VehicleBookingStatus.COMPLETED) {
            throw new BusinessRuleViolationException("Completed booking cannot be cancelled");
        }
        booking.setStatus(VehicleBookingStatus.CANCELLED);
        return vehicleBookingMapper.toResponse(vehicleBookingsRepository.save(booking));
    }

    @Override
    @Transactional(readOnly = true)
    public VehicleBookingResponse findById(UUID id) {
        return vehicleBookingMapper.toResponse(getBooking(id));
    }

    @Override
    @Transactional(readOnly = true)
    public List<VehicleBookingResponse> findAll(VehicleBookingStatus status, UUID vehicleId, UUID driverId, UUID orderId, UUID manifestId, UUID taskId) {
        if (vehicleId != null) {
            return findByVehicleId(vehicleId);
        }
        if (driverId != null) {
            return findByDriverId(driverId);
        }
        if (status != null) {
            return vehicleBookingsRepository.findByStatus(status).stream().map(vehicleBookingMapper::toResponse).toList();
        }
        return vehicleBookingsRepository.findAll().stream()
                .filter(b -> orderId == null || orderId.equals(b.getOrderId()))
                .filter(b -> manifestId == null || manifestId.equals(b.getManifestId()))
                .filter(b -> taskId == null || taskId.equals(b.getTaskId()))
                .map(vehicleBookingMapper::toResponse)
                .toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<VehicleBookingResponse> findByVehicleId(UUID vehicleId) {
        return vehicleBookingsRepository.findByVehicle_Id(vehicleId).stream().map(vehicleBookingMapper::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<VehicleBookingResponse> findByDriverId(UUID driverId) {
        return vehicleBookingsRepository.findByDriver_Id(driverId).stream().map(vehicleBookingMapper::toResponse).toList();
    }

    @Override
    @Transactional(readOnly = true)
    public List<UUID> findAvailableVehicleIds(LocalDateTime plannedStartAt, LocalDateTime plannedEndAt) {
        validateTimeRange(plannedStartAt, plannedEndAt);
        return vehiclesRepository.findAll().stream()
                .filter(vehicle -> vehicle.getStatus() == VehicleStatus.ACTIVE)
                .filter(vehicle -> vehicleBookingsRepository.findByVehicle_Id(vehicle.getId()).stream()
                        .noneMatch(booking -> ACTIVE_STATUSES.contains(booking.getStatus()) && overlaps(booking.getPlannedStartAt(), booking.getPlannedEndAt(), plannedStartAt, plannedEndAt)))
                .map(vehicle -> vehicle.getId())
                .toList();
    }

    private VehicleBookings getBooking(UUID id) {
        return vehicleBookingsRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Vehicle booking not found: " + id));
    }

    private Vehicles getVehicle(UUID id) {
        return vehiclesRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Vehicle not found: " + id));
    }

    private Drivers getDriver(UUID id) {
        return driversRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Driver not found: " + id));
    }

    private void validateVehicleAndDriverPair(Vehicles vehicle, Drivers driver) {
        if (driver.getCurrentVehicleId() == null || !driver.getCurrentVehicleId().equals(vehicle.getId())) {
            throw new BusinessRuleViolationException("Driver must be assigned to the booked vehicle");
        }
    }

    private void validateVehicleStatus(Vehicles vehicle) {
        if (vehicle.getStatus() != VehicleStatus.ACTIVE) {
            throw new BusinessRuleViolationException("Vehicle is not available for booking");
        }
    }

    private void validateDriverStatus(Drivers driver) {
        if (driver.getStatus() != DriverStatus.BUSY) {
            throw new BusinessRuleViolationException("Driver must be in BUSY status before booking");
        }
    }

    private void validateTimeRange(LocalDateTime startAt, LocalDateTime endAt) {
        if (startAt == null || endAt == null) {
            throw new BusinessRuleViolationException("Booking start and end times are required");
        }
        if (!startAt.isBefore(endAt)) {
            throw new BusinessRuleViolationException("Booking start time must be before end time");
        }
    }

    private void ensureNoOverlap(UUID vehicleId, UUID driverId, LocalDateTime startAt, LocalDateTime endAt, UUID ignoreBookingId) {
        boolean vehicleConflict = vehicleBookingsRepository.findByVehicle_Id(vehicleId).stream()
                .filter(b -> ignoreBookingId == null || !ignoreBookingId.equals(b.getId()))
                .anyMatch(b -> ACTIVE_STATUSES.contains(b.getStatus()) && overlaps(b.getPlannedStartAt(), b.getPlannedEndAt(), startAt, endAt));
        if (vehicleConflict) {
            throw new BusinessRuleViolationException("Vehicle already has an overlapping booking");
        }

        boolean driverConflict = vehicleBookingsRepository.findByDriver_Id(driverId).stream()
                .filter(b -> ignoreBookingId == null || !ignoreBookingId.equals(b.getId()))
                .anyMatch(b -> ACTIVE_STATUSES.contains(b.getStatus()) && overlaps(b.getPlannedStartAt(), b.getPlannedEndAt(), startAt, endAt));
        if (driverConflict) {
            throw new BusinessRuleViolationException("Driver already has an overlapping booking");
        }
    }

    private boolean overlaps(LocalDateTime existingStart, LocalDateTime existingEnd, LocalDateTime newStart, LocalDateTime newEnd) {
        return newStart.isBefore(existingEnd) && newEnd.isAfter(existingStart);
    }

    private String generateBookingCode() {
        String code;
        do {
            code = "BKG-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
        } while (vehicleBookingsRepository.findByBookingCode(code).isPresent());
        return code;
    }

    private void ensureEditable(VehicleBookings booking) {
        if (booking.getStatus() == VehicleBookingStatus.COMPLETED || booking.getStatus() == VehicleBookingStatus.CANCELLED) {
            throw new BusinessRuleViolationException("Completed or cancelled booking cannot be edited");
        }
    }

    private void transitionStatus(VehicleBookings booking, VehicleBookingStatus nextStatus) {
        if (booking.getStatus() == nextStatus) {
            return;
        }
        if (booking.getStatus() == VehicleBookingStatus.COMPLETED) {
            throw new BusinessRuleViolationException("Completed booking cannot change status");
        }

        boolean allowed = switch (booking.getStatus()) {
            case BOOKED -> nextStatus == VehicleBookingStatus.IN_PROGRESS || nextStatus == VehicleBookingStatus.CANCELLED;
            case IN_PROGRESS -> nextStatus == VehicleBookingStatus.COMPLETED || nextStatus == VehicleBookingStatus.CANCELLED;
            default -> false;
        };

        if (!allowed) {
            throw new BusinessRuleViolationException("Invalid booking status transition from " + booking.getStatus() + " to " + nextStatus);
        }

        booking.setStatus(nextStatus);
    }
}