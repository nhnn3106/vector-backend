package fit.iuh.se.orderservice.entities.claim;

public enum ClaimStatus {
    AWAITING_BUSINESS, OPEN, UNDER_REVIEW, NEED_INFO, APPROVED, APPROVED_PLATFORM, REJECTED, DISMISSED;

    public boolean isOpen() {
        return this == AWAITING_BUSINESS || this == OPEN || this == UNDER_REVIEW || this == NEED_INFO;
    }
}
