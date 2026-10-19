package fit.iuh.se.paymentservice.dto;

import lombok.Data;

import java.math.BigDecimal;

@Data
public class CodCollectionContractDto {
    private String orderId;
    private String orderCode;
    private String fleetDriverId;
    private String driverUserId;
    private String businessUserId;
    private String paymentMethod;
    private String orderStatus;
    private BigDecimal declaredValue;
    /** {@link #KIND_GOODS} (mặc định, cả với order-service bản cũ) hoặc {@link #KIND_SHIPPING_FEE}. */
    private String collectionKind;
    /** Phần phí ship của tài xế — chỉ có nghĩa với {@link #KIND_SHIPPING_FEE}. */
    private BigDecimal shippingFee;
    private boolean collectionEligible;
    /**
     * true = order-service dựng hợp đồng từ các kiện tài xế này đã bàn giao sau
     * tai nạn / hỏng xe (kiện giờ đứng tên tài xế thay) — chỉ để nhả ký quỹ.
     */
    private boolean handoffRelease;
    /**
     * true = hợp đồng chỉ gồm các kiện order-service chỉ định (huỷ một phần đơn):
     * chỉ nhả ký quỹ của chúng, không huỷ phần thu hộ COD của các kiện khác.
     */
    private boolean partialRelease;

    public static final String KIND_GOODS = "GOODS";
    /** Đơn COD khai giá 0: QR thu phí ship thay cho tiền mặt, tiền thuộc về tài xế/nền tảng. */
    public static final String KIND_SHIPPING_FEE = "SHIPPING_FEE";

    public boolean isShippingFeeCollection() {
        return KIND_SHIPPING_FEE.equalsIgnoreCase(collectionKind);
    }

    public String kind() {
        return isShippingFeeCollection() ? KIND_SHIPPING_FEE : KIND_GOODS;
    }

    /** Số tiền khách phải chuyển khoản / số tiền của dòng cod_settlements. */
    public BigDecimal collectionAmount() {
        return isShippingFeeCollection() ? shippingFee : declaredValue;
    }
}
