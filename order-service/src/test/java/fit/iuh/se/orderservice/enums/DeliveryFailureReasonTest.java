package fit.iuh.se.orderservice.enums;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class DeliveryFailureReasonTest {

    @Test
    void labelsForAllFiveCodes() {
        assertEquals("không liên lạc được người nhận", DeliveryFailureReason.labelOf("RECIPIENT_UNREACHABLE"));
        assertEquals("người nhận hẹn giao lại", DeliveryFailureReason.labelOf("RECIPIENT_RESCHEDULED"));
        assertEquals("sai hoặc không tìm thấy địa chỉ", DeliveryFailureReason.labelOf("WRONG_ADDRESS"));
        assertEquals("người nhận từ chối nhận hàng", DeliveryFailureReason.labelOf("RECIPIENT_REFUSED"));
        assertEquals("lý do khác", DeliveryFailureReason.labelOf("OTHER"));
    }

    @Test
    void nullAndUnknown() {
        assertEquals("không rõ lý do", DeliveryFailureReason.labelOf(null));
        assertEquals("lý do khác", DeliveryFailureReason.labelOf("xyz"));
        assertEquals("lý do khác", DeliveryFailureReason.labelOf("wrong_address"));
    }
}
