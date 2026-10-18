package iuh.fit.se.fleetservice.enums;

public enum IncidentType {
    /** Va chạm / tai nạn — tài xế tự báo, hoặc tự xác nhận sau 5 phút mất tín hiệu. */
    ACCIDENT,
    /**
     * Hỏng xe — tài xế tự báo. Dùng chung luồng với tai nạn (khoá tài xế + xe,
     * huỷ chuyến dở, cử tài xế khác tới lấy hàng), chỉ khác nhãn hiển thị.
     */
    BREAKDOWN,
    /** Hệ thống tự ghi khi tài xế mất tín hiệu lúc đang BUSY; không hiện trên giao diện. */
    NETWORK_ISSUE;

    /** Loại sự cố làm xe không chạy tiếp được: cùng luồng huỷ chuyến + bàn giao hàng. */
    public boolean stopsVehicle() {
        return this == ACCIDENT || this == BREAKDOWN;
    }
}
