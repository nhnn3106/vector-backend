package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.EnterpriseOwnerResponse;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class EnterpriseOwnershipResolverImplTest {
    @Mock private RestTemplate restTemplate;
    private EnterpriseOwnershipResolverImpl resolver;

    @BeforeEach
    void setUp() {
        resolver = new EnterpriseOwnershipResolverImpl(restTemplate);
        ReflectionTestUtils.setField(resolver, "iamServiceBaseUrl", "http://iam-service:8081");
    }

    @Test
    void resolvesOwnerAndForwardsTheOriginalBearerToken() {
        UUID enterpriseId = UUID.randomUUID();
        UUID ownerId = UUID.randomUUID();
        EnterpriseOwnerResponse owner = new EnterpriseOwnerResponse();
        owner.setEnterpriseId(enterpriseId);
        owner.setUserId(ownerId);
        owner.setVerifyStatus("APPROVED");
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(ApiResponse.success(owner)));

        assertEquals(ownerId, resolver.resolveOwnerUserId(enterpriseId, "Bearer verified-token"));
        ArgumentCaptor<org.springframework.http.HttpEntity<?>> request = ArgumentCaptor.forClass(org.springframework.http.HttpEntity.class);
        org.mockito.Mockito.verify(restTemplate).exchange(
                eq("http://iam-service:8081/v1/enterprises/" + enterpriseId + "/owner"),
                eq(HttpMethod.GET), request.capture(), any(org.springframework.core.ParameterizedTypeReference.class));
        assertEquals("Bearer verified-token", request.getValue().getHeaders().getFirst("Authorization"));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"PENDING", "REJECTED"})
    void refusesAnEnterpriseThatIsNotKycApproved(String verifyStatus) {
        UUID enterpriseId = UUID.randomUUID();
        EnterpriseOwnerResponse owner = new EnterpriseOwnerResponse();
        owner.setEnterpriseId(enterpriseId);
        owner.setUserId(UUID.randomUUID());
        owner.setVerifyStatus(verifyStatus);
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(ApiResponse.success(owner)));

        assertThrows(ForbiddenException.class, () -> resolver.resolveOwnerUserId(enterpriseId, "Bearer token"));
    }

    @Test
    void rejectsMissingBearerBeforeCallingIam() {
        assertThrows(ForbiddenException.class, () -> resolver.resolveOwnerUserId(UUID.randomUUID(), null));
        org.mockito.Mockito.verifyNoInteractions(restTemplate);
    }

    @Test
    void rejectsMalformedIamPayload() {
        EnterpriseOwnerResponse owner = new EnterpriseOwnerResponse();
        owner.setEnterpriseId(UUID.randomUUID());
        owner.setUserId(UUID.randomUUID());
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenReturn(ResponseEntity.ok(ApiResponse.success(owner)));
        assertThrows(PricingUnavailableException.class,
                () -> resolver.resolveOwnerUserId(UUID.randomUUID(), "Bearer token"));
    }

    @Test
    void mapsIamAuthorizationAndAvailabilityFailures() {
        UUID enterpriseId = UUID.randomUUID();
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenThrow(HttpClientErrorException.create(HttpStatus.FORBIDDEN, "forbidden", null, null, null));
        assertThrows(ForbiddenException.class, () -> resolver.resolveOwnerUserId(enterpriseId, "Bearer token"));

        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenThrow(new ResourceAccessException("DNS unavailable"));
        assertThrows(PricingUnavailableException.class, () -> resolver.resolveOwnerUserId(enterpriseId, "Bearer token"));
    }

    @Test
    void mapsMissingEnterpriseToBadRequestWithoutDisclosingIamDetails() {
        when(restTemplate.exchange(anyString(), eq(HttpMethod.GET), any(), any(org.springframework.core.ParameterizedTypeReference.class)))
                .thenThrow(HttpClientErrorException.create(HttpStatus.NOT_FOUND, "not found", null, null, null));
        assertThrows(BadRequestException.class,
                () -> resolver.resolveOwnerUserId(UUID.randomUUID(), "Bearer token"));
    }
}
