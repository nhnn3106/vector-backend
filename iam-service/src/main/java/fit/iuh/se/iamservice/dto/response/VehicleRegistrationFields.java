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
    private String vehicleType;
    private String brand;
    private Double maxWeightKg;
    private Double boxLengthCm;
    private Double boxWidthCm;
    private Double boxHeightCm;
    private String inspectionExpiryDate;
    private String ownerName;
}
