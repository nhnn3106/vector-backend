package iuh.fit.se.fleetservice.enums;

public enum DriverStatus {
    AVAILABLE, BUSY, OFFLINE,
    /** Driver has a confirmed accident incident open; blocked from AVAILABLE/BUSY until an ops resolves the incident. */
    INCIDENT
}
