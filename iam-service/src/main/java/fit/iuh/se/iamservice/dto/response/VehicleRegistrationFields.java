package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** Fields Gemini extracts from a Vietnamese vehicle inspection certificate (giấy đăng kiểm) photo. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VehicleRegistrationFields {
    private String plateNumber;
    /** "Loại phương tiện" exactly as printed, e.g. "Ô tô tải (đông lạnh)". */
    private String vehicleType;
    /** THUONG / BAO_ON / DONG_LANH / XE_MAY / KHAC — read from the vehicleType line, never guessed from the photo. */
    private String bodyType;
    /** NONE / CHILLED / FROZEN implied by bodyType; null for XE_MAY / KHAC (not an accepted cargo vehicle). */
    private String refrigeration;
    private String brand;
    private Double maxWeightKg;
    private Double boxLengthCm;
    private Double boxWidthCm;
    private Double boxHeightCm;
    private String inspectionExpiryDate;
    private String ownerName;
}
