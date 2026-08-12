package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.response.AuthResponse;
import fit.iuh.se.iamservice.dto.response.UserResponse;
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
import fit.iuh.se.iamservice.repository.SessionRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.security.JwtTokenProvider;
import fit.iuh.se.iamservice.service.UserEventPublisherService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class AuthServiceImplTest {

    @Mock
    private UserRepository userRepository;
    @Mock
    private SessionRepository sessionRepository;
    @Mock
    private JwtTokenProvider tokenProvider;
    @Mock
    private PasswordEncoder passwordEncoder;
    @Mock
    private RoleRepository roleRepository;
    @Mock
    private DriverRepository driverRepository;
    @Mock
    private EnterpriseRepository enterpriseRepository;
    @Mock
    private EnterpriseMessagePublisher enterpriseMessagePublisher;
    @Mock
    private UserEventPublisherService userEventPublisherService;

    private AuthServiceImpl authService;

    @BeforeEach
    void setUp() {
        authService = new AuthServiceImpl(
                userRepository,
                sessionRepository,
                tokenProvider,
                passwordEncoder,
                roleRepository,
                driverRepository,
                enterpriseRepository,
                enterpriseMessagePublisher,
                "test-google-client-id",
                userEventPublisherService
        );
    }

    @Test
    void getMeReturnsSpecializedProfilesAsChildrenOfUser() {
        UUID userId = UUID.randomUUID();
        UUID driverId = UUID.randomUUID();
        UUID enterpriseId = UUID.randomUUID();
        User user = User.builder()
                .id(userId)
                .phoneNumber("0898000000")
                .email("profile@vector.local")
                .displayName("Vector profile")
                .status(UserStatus.ACTIVE)
                .loginType(LoginType.LOCAL)
                .roles(new HashSet<>(Set.of(Role.builder().name(RoleType.DRIVER).build())))
                .build();
        Driver driver = Driver.builder()
                .id(driverId)
                .user(user)
                .fullName("Vector Driver")
                .verifyStatus(VerifyStatus.APPROVED)
                .driverStatus(DriverStatus.ACTIVE)
                .build();
        Enterprise enterprise = Enterprise.builder()
                .id(enterpriseId)
                .user(user)
                .companyLegalName("Vector Logistics")
                .taxCode("0310000000")
                .verifyStatus(VerifyStatus.PENDING)
                .build();

        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(driverRepository.findByUserId(userId)).thenReturn(Optional.of(driver));
        when(enterpriseRepository.findByUserId(userId)).thenReturn(Optional.of(enterprise));

        AuthResponse response = authService.getMe(userId);
        UserResponse currentUser = assertInstanceOf(UserResponse.class, response.getData());

        assertEquals(200, response.getStatus());
        assertNotNull(currentUser.getDriverProfile());
        assertEquals(driverId, currentUser.getDriverProfile().getId());
        assertEquals(DriverStatus.ACTIVE, currentUser.getDriverStatus());
        assertNotNull(currentUser.getEnterpriseProfile());
        assertEquals(enterpriseId, currentUser.getEnterpriseProfile().getId());
    }
}
