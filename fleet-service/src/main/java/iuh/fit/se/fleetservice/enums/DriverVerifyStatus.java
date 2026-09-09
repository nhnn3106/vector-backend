package iuh.fit.se.fleetservice.enums;

/** Mirrors iam-service's KYC verify state so fleet can gate dispatch eligibility on it. */
public enum DriverVerifyStatus {
    PENDING,
    APPROVED,
    REJECTED
}
