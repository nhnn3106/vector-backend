package iuh.fit.se.fleetservice.enums;

/**
 * Tracks the "are you OK?" round-trip for an incident auto-created after a
 * driver goes silent while BUSY (see IncidentsServiceImpl#createSuspectedAccident).
 * Null on an incident means it was reported directly by the driver — no
 * confirmation window ever applied.
 */
public enum DriverConfirmationStatus {
    PENDING, CONFIRMED_OK, CONFIRMED_ACCIDENT
}
