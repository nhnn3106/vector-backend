package fit.iuh.se.orderservice.dto.request;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DriverRatingRequest {
    @NotNull(message = "Vui lòng chọn số sao.")
    @Min(value = 1, message = "Số sao tối thiểu là 1.")
    @Max(value = 5, message = "Số sao tối đa là 5.")
    private Integer stars;

    @Size(max = 500, message = "Nhận xét tối đa 500 ký tự.")
    private String comment;
}
