package fit.iuh.se.orderservice.enums;

/**
 * Hạng thành viên dùng chung cho tài xế và doanh nghiệp, xếp từ thấp tới cao.
 * Quyền lợi của từng hạng (phí nền tảng / giảm cước) nằm ở TierProperties.
 */
public enum MembershipTier {
    DONG("Đồng"),
    BAC("Bạc"),
    VANG("Vàng"),
    KIM_CUONG("Kim cương");

    private final String label;

    MembershipTier(String label) {
        this.label = label;
    }

    public String getLabel() {
        return label;
    }
}
