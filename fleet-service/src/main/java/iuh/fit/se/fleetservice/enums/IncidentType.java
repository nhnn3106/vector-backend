package iuh.fit.se.fleetservice.enums;

public enum IncidentType {
    /** Va chạm / tai nạn — loại duy nhất tài xế được tự báo. */
    ACCIDENT,
    /** Hệ thống tự ghi khi tài xế mất tín hiệu lúc đang BUSY; không hiện trên giao diện. */
    NETWORK_ISSUE
}
