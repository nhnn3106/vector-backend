package fit.iuh.se.iamservice.enums;

public enum DocumentType {
    /** Mặt trước CCCD / thẻ Căn cước: đọc số, họ tên, ngày sinh. */
    NATIONAL_ID,
    /** Mặt sau CCCD / thẻ Căn cước: không có trường nào cần đọc, chỉ kiểm đúng loại giấy. */
    NATIONAL_ID_BACK,
    DRIVER_LICENSE,
    VEHICLE_REGISTRATION;

    /** Loại giấy tờ mà ảnh phải là khi tải vào ô này. */
    public DocumentKind expectedKind() {
        return switch (this) {
            case NATIONAL_ID -> DocumentKind.NATIONAL_ID_FRONT;
            case NATIONAL_ID_BACK -> DocumentKind.NATIONAL_ID_BACK;
            case DRIVER_LICENSE -> DocumentKind.DRIVER_LICENSE;
            case VEHICLE_REGISTRATION -> DocumentKind.VEHICLE_REGISTRATION;
        };
    }
}
