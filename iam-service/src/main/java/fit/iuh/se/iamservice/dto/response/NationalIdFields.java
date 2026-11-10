package fit.iuh.se.iamservice.dto.response;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/** Fields Gemini extracts from the front of a Vietnamese citizen ID card (CCCD / thẻ căn cước) photo. */
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class NationalIdFields {
    private String nationalId;
    private String fullName;
    private String dateOfBirth;
}
