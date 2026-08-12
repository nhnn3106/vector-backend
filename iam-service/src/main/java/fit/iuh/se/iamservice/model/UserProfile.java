package fit.iuh.se.iamservice.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.LocalDate;
import java.util.UUID;

@Entity
@Table(name = "user_profiles")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UserProfile {

    @Id
    @Column(name = "user_id")
    private UUID userId;

    @OneToOne
    @MapsId
    @JoinColumn(name = "user_id")
    private User user;

    private LocalDate dob;

    @Column(length = 20)
    private String gender;

    @Column(length = 500)
    private String address;

    @Column(length = 500)
    private String contactAddress;

    @Column(name = "identity_card_number", length = 50)
    private String identityCardNumber;

    @Column(name = "identity_card_issue_date")
    private LocalDate identityCardIssueDate;

    @Column(name = "identity_card_issue_place", length = 255)
    private String identityCardIssuePlace;

    @Column(name = "identity_card_front_image_url", length = 500)
    private String identityCardFrontImageUrl;

    @Column(name = "identity_card_back_image_url", length = 500)
    private String identityCardBackImageUrl;
}
