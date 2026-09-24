package fit.iuh.se.orderservice.geo;

import fit.iuh.se.orderservice.entities.OrderContact;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * Gắn quận/huyện + tỉnh cho điểm lấy và điểm giao theo TOẠ ĐỘ — web chỉ gửi
 * một chuỗi địa chỉ Mapbox, không có trường quận. Luôn ghi đè giá trị client
 * gửi (nếu có) để mọi đơn được gắn quận theo cùng một bộ ranh giới.
 */
@Component
@RequiredArgsConstructor
public class OrderAreaTagger {

    private final DistrictLocator districtLocator;

    /** @return true nếu có ít nhất một trường thay đổi. */
    public boolean tag(OrderContact contact) {
        if (contact == null) return false;
        boolean changed = false;

        var receiver = districtLocator.locate(contact.getReceiverLat(), contact.getReceiverLng());
        String receiverDistrict = receiver.map(DistrictLocator.AdminArea::district).orElse(null);
        String receiverProvince = receiver.map(DistrictLocator.AdminArea::province).orElse(null);
        if (!equals(receiverDistrict, contact.getReceiverDistrict()) || !equals(receiverProvince, contact.getReceiverProvince())) {
            contact.setReceiverDistrict(receiverDistrict);
            contact.setReceiverProvince(receiverProvince);
            changed = true;
        }

        var sender = districtLocator.locate(contact.getSenderLat(), contact.getSenderLng());
        String senderDistrict = sender.map(DistrictLocator.AdminArea::district).orElse(null);
        String senderProvince = sender.map(DistrictLocator.AdminArea::province).orElse(null);
        if (!equals(senderDistrict, contact.getSenderDistrict()) || !equals(senderProvince, contact.getSenderProvince())) {
            contact.setSenderDistrict(senderDistrict);
            contact.setSenderProvince(senderProvince);
            changed = true;
        }
        return changed;
    }

    private static boolean equals(String a, String b) {
        return a == null ? b == null : a.equals(b);
    }
}
