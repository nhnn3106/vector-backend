package fit.iuh.se.iamservice.config;

import fit.iuh.se.iamservice.dto.event.BusinessUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverUserCreatedEvent;
import fit.iuh.se.iamservice.dto.event.DriverVerifiedEvent;
import fit.iuh.se.iamservice.dto.event.EnterpriseVerifiedEvent;
import fit.iuh.se.iamservice.dto.message.EnterpriseCreatedMessage;
import fit.iuh.se.iamservice.enums.DriverStatus;
import fit.iuh.se.iamservice.enums.LoginType;
import fit.iuh.se.iamservice.enums.RoleType;
import fit.iuh.se.iamservice.enums.UserStatus;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.Role;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.publisher.EnterpriseMessagePublisher;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.RoleRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.HashSet;
import java.util.Set;

/**
 * Development-only, idempotent fixture data. It owns IAM records only and
 * publishes existing contracts for Fleet and Dispatcher to build projections.
 */
@Component
@Slf4j
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.seed.demo-data", havingValue = "true")
public class DataSeeder implements CommandLineRunner {

    static final String DEMO_PASSWORD = "VectorDemo123!";

    private final RoleRepository roleRepository;
    private final UserRepository userRepository;
    private final EnterpriseRepository enterpriseRepository;
    private final DriverRepository driverRepository;
    private final PasswordEncoder passwordEncoder;
    private final EnterpriseMessagePublisher enterpriseMessagePublisher;
    private final UserEventPublisherService userEventPublisher;

    @Override
    public void run(String... args) {
        for (RoleType roleType : RoleType.values()) {
            roleRepository.findByName(roleType)
                    .orElseGet(() -> roleRepository.save(Role.builder().name(roleType).build()));
        }

        User admin = ensureUser(
                "admin@vector.com",
                "0900000000",
                "Vector Administrator",
                RoleType.SUPER_ADMIN,
                "admin"
        );
        for (int index = 1; index <= 5; index++) {
            User businessUser = ensureUser(
                    "business%02d@vector.test".formatted(index),
                    "09000001%02d".formatted(index),
                    "Vector Business %02d".formatted(index),
                    RoleType.BUSINESS,
                    DEMO_PASSWORD);
            ensureEnterprise(businessUser, admin, index);

            User driverUser = ensureUser(
                    "driver%02d@vector.test".formatted(index),
                    "09000002%02d".formatted(index),
                    "Vector Driver %02d".formatted(index),
                    RoleType.DRIVER,
                    DEMO_PASSWORD);
            ensureDriver(driverUser, admin, index);
        }

        log.info("Demo IAM seed complete: 1 admin, 5 business accounts, 5 driver accounts.");
    }

    private User ensureUser(String email, String phoneNumber, String displayName, RoleType roleType, String rawPassword) {
        return userRepository.findByEmail(email).orElseGet(() -> {
            Role role = roleRepository.findByName(roleType)
                    .orElseThrow(() -> new IllegalStateException("Missing required role " + roleType));
            User user = User.builder()
                    .email(email)
                    .phoneNumber(phoneNumber)
                    .displayName(displayName)
                    .passwordHash(passwordEncoder.encode(rawPassword))
                    .roles(new HashSet<>(Set.of(role)))
                    .status(UserStatus.ACTIVE)
                    .isRoleSelected(true)
                    .isEmailVerified(true)
                    .isPhoneVerified(true)
                    .loginType(LoginType.LOCAL)
                    .build();
            User savedUser = userRepository.save(user);
            log.info("Created demo {} account {}", roleType, email);
            return savedUser;
        });
    }

    private void ensureEnterprise(User businessUser, User admin, int index) {
        Enterprise existingEnterprise = enterpriseRepository.findByUserId(businessUser.getId()).orElse(null);
        if (existingEnterprise != null) {
            publishEnterpriseProjectionEvents(existingEnterprise, businessUser);
            return;
        }

        String taxCode = "VECTOR-DEMO-BIZ-%02d".formatted(index);
        if (enterpriseRepository.findByTaxCode(taxCode).isPresent()) {
            log.warn("Skipped demo enterprise {} because tax code {} is already in use.", businessUser.getEmail(), taxCode);
            return;
        }

        Enterprise enterprise = enterpriseRepository.save(Enterprise.builder()
                .user(businessUser)
                .companyLegalName("Vector Demo Business %02d Co., Ltd.".formatted(index))
                .taxCode(taxCode)
                .businessLicenseUrl("https://example.invalid/vector-demo/business-license-%02d.pdf".formatted(index))
                .streetAddress("%d Demo Street, Ho Chi Minh City".formatted(index))
                .latitude(10.7769 + (index * 0.002D))
                .longitude(106.7009 + (index * 0.002D))
                .verifyStatus(VerifyStatus.APPROVED)
                .verifiedBy(admin)
                .verifiedAt(Instant.now())
                .build());

        publishEnterpriseProjectionEvents(enterprise, businessUser);
    }

    private void publishEnterpriseProjectionEvents(Enterprise enterprise, User businessUser) {
        enterpriseMessagePublisher.publishEnterpriseCreatedEvent(EnterpriseCreatedMessage.builder()
                .enterpriseId(enterprise.getId())
                .userId(businessUser.getId())
                .email(businessUser.getEmail())
                .phoneNumber(businessUser.getPhoneNumber())
                .companyLegalName(enterprise.getCompanyLegalName())
                .taxCode(enterprise.getTaxCode())
                .streetAddress(enterprise.getStreetAddress())
                .longitude(enterprise.getLongitude())
                .latitude(enterprise.getLatitude())
                .createdAt(Instant.now())
                .build());
        userEventPublisher.publishEnterpriseVerified(EnterpriseVerifiedEvent.builder()
                .userId(businessUser.getId())
                .enterpriseId(enterprise.getId())
                .role(RoleType.BUSINESS.name())
                .verifyStatus(VerifyStatus.APPROVED.name())
                .companyLegalName(enterprise.getCompanyLegalName())
                .phoneNumber(businessUser.getPhoneNumber())
                .streetAddress(enterprise.getStreetAddress())
                .latitude(enterprise.getLatitude())
                .longitude(enterprise.getLongitude())
                .build());
                
        userEventPublisher.publishBusinessCreated(BusinessUserCreatedEvent.builder()
                .userId(businessUser.getId())
                .email(businessUser.getEmail())
                .phoneNumber(businessUser.getPhoneNumber())
                .displayName(businessUser.getDisplayName())
                .build());
    }

    private void ensureDriver(User driverUser, User admin, int index) {
        Driver existingDriver = driverRepository.findByUserId(driverUser.getId()).orElse(null);
        if (existingDriver != null) {
            publishDriverProjectionEvent(existingDriver, driverUser);
            return;
        }

        Driver driver = driverRepository.save(Driver.builder()
                .user(driverUser)
                .fullName(driverUser.getDisplayName())
                .nationalId("DEMO-NATIONAL-ID-%02d".formatted(index))
                .nationalIdFrontUrl("https://example.invalid/vector-demo/national-id-%02d-front.jpg".formatted(index))
                .nationalIdBackUrl("https://example.invalid/vector-demo/national-id-%02d-back.jpg".formatted(index))
                .licenseNumber("DEMO-LICENSE-%02d".formatted(index))
                .licenseClass("B2")
                .licenseFrontUrl("https://example.invalid/vector-demo/license-%02d-front.jpg".formatted(index))
                .licenseBackUrl("https://example.invalid/vector-demo/license-%02d-back.jpg".formatted(index))
                .verifyStatus(VerifyStatus.APPROVED)
                .driverStatus(DriverStatus.ACTIVE)
                .verifiedBy(admin)
                .verifiedAt(Instant.now())
                .build());

        publishDriverProjectionEvent(driver, driverUser);
    }

    private void publishDriverProjectionEvent(Driver driver, User driverUser) {
        userEventPublisher.publishDriverCreated(DriverUserCreatedEvent.builder()
                .userId(driverUser.getId())
                .email(driverUser.getEmail())
                .phoneNumber(driverUser.getPhoneNumber())
                .displayName(driver.getFullName())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .nationalId(driver.getNationalId())
                .build());

        // Driver seed rows above go straight to APPROVED (skip a fake KYC
        // review for demo data), but fleet-service's own verifyStatus copy
        // only ever moves via this event (see UserEventListener -
        // handleDriverVerifiedEvent). Without republishing it here too, every
        // seeded test driver stays stuck at fleet-service's default PENDING
        // and DriversServiceImpl#updateStatus refuses to let them go
        // AVAILABLE, exactly like an unapproved real driver would.
        if (driver.getVerifyStatus() == VerifyStatus.APPROVED) {
            userEventPublisher.publishDriverVerified(DriverVerifiedEvent.builder()
                    .userId(driverUser.getId())
                    .driverId(driver.getId())
                    .role("DRIVER")
                    .verifyStatus(VerifyStatus.APPROVED.name())
                    .build());
        }
    }
}
