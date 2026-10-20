package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.AnonymousAuthenticationToken;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class EnterpriseOwnershipServiceImplTest {
    @Mock
    private EnterpriseRepository repository;
    private EnterpriseOwnershipServiceImpl service;
    private final UUID enterpriseId = UUID.randomUUID();
    private final UUID ownerId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        service = new EnterpriseOwnershipServiceImpl(repository);
    }

    @Test
    void businessCanResolveItsOwnWalletOwner() {
        when(repository.findByUserId(ownerId)).thenReturn(Optional.of(enterprise()));
        var response = service.getOwner(enterpriseId, caller(ownerId, "BUSINESS"));
        assertEquals(enterpriseId, response.getEnterpriseId());
        assertEquals(ownerId, response.getUserId());
        verify(repository, never()).findById(any());
    }

    @ParameterizedTest
    @ValueSource(strings = {"SUPER_ADMIN"})
    void delegatedCreationReturnsBusinessOwnerNotCaller(String role) {
        when(repository.findById(enterpriseId)).thenReturn(Optional.of(enterprise()));
        UUID staffId = UUID.randomUUID();
        var response = service.getOwner(enterpriseId, caller(staffId, role));
        assertEquals(ownerId, response.getUserId());
        assertNotEquals(staffId, response.getUserId());
    }

    @Test
    void businessCannotProbeAnotherEnterprise() {
        when(repository.findByUserId(ownerId)).thenReturn(Optional.of(enterprise()));
        assertStatus(HttpStatus.FORBIDDEN, UUID.randomUUID(), caller(ownerId, "BUSINESS"));
        verify(repository, never()).findById(any());
    }

    @Test
    void businessWithoutProfileIsRejected() {
        when(repository.findByUserId(ownerId)).thenReturn(Optional.empty());
        assertStatus(HttpStatus.FORBIDDEN, enterpriseId, caller(ownerId, "BUSINESS"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"DRIVER", "DISPATCHER"})
    void driverAndRetiredDispatcherCannotResolveOwnership(String role) {
        assertStatus(HttpStatus.FORBIDDEN, enterpriseId, caller(ownerId, role));
        verifyNoInteractions(repository);
    }

    @Test
    void unauthenticatedAndAnonymousCallersAreRejected() {
        assertStatus(HttpStatus.UNAUTHORIZED, enterpriseId, null);
        assertStatus(HttpStatus.UNAUTHORIZED, enterpriseId,
                new UsernamePasswordAuthenticationToken(ownerId, null));
        assertStatus(HttpStatus.UNAUTHORIZED, enterpriseId,
                new AnonymousAuthenticationToken("test-key", "anonymousUser",
                        List.of(new SimpleGrantedAuthority("ROLE_ANONYMOUS"))));
        verifyNoInteractions(repository);
    }

    @Test
    void invalidCallerIdentityIsRejectedBeforeLookup() {
        Authentication invalid = new UsernamePasswordAuthenticationToken("internal-service", null,
                List.of(new SimpleGrantedAuthority("SUPER_ADMIN")));
        assertStatus(HttpStatus.UNAUTHORIZED, enterpriseId, invalid);
        verifyNoInteractions(repository);
    }

    @Test
    void missingEnterpriseIdIsRejectedBeforeLookup() {
        assertStatus(HttpStatus.BAD_REQUEST, null, caller(ownerId, "SUPER_ADMIN"));
        verifyNoInteractions(repository);
    }

    @Test
    void missingEnterpriseReturnsNotFoundForAuthorizedStaff() {
        when(repository.findById(enterpriseId)).thenReturn(Optional.empty());
        assertStatus(HttpStatus.NOT_FOUND, enterpriseId, caller(ownerId, "SUPER_ADMIN"));
    }

    @Test
    void missingOwnerFailsClosed() {
        Enterprise enterprise = enterprise();
        enterprise.setUser(null);
        when(repository.findById(enterpriseId)).thenReturn(Optional.of(enterprise));
        assertStatus(HttpStatus.SERVICE_UNAVAILABLE, enterpriseId, caller(ownerId, "SUPER_ADMIN"));
        enterprise.setUser(new User());
        assertStatus(HttpStatus.SERVICE_UNAVAILABLE, enterpriseId, caller(ownerId, "SUPER_ADMIN"));
    }

    private Enterprise enterprise() {
        return Enterprise.builder().id(enterpriseId).user(User.builder().id(ownerId).build()).build();
    }

    private Authentication caller(UUID userId, String role) {
        return new UsernamePasswordAuthenticationToken(userId, null,
                List.of(new SimpleGrantedAuthority(role)));
    }

    private void assertStatus(HttpStatus expected, UUID id, Authentication authentication) {
        var error = assertThrows(ResponseStatusException.class, () -> service.getOwner(id, authentication));
        assertEquals(expected, error.getStatusCode());
    }
}
