package fit.iuh.se.storageservice.service;

import fit.iuh.se.storageservice.config.HttpClients;
import fit.iuh.se.storageservice.security.JwtAuthenticationFilter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

import java.time.Duration;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
public class EvidenceAuthorizationService {

    private final RestClient restClient;
    private final String internalApiKey;

    public EvidenceAuthorizationService(
            @Value("${order-service.url}") String orderServiceUrl,
            @Value("${app.internal-api-key:}") String internalApiKey) {
        this.restClient = RestClient.builder()
                .requestFactory(HttpClients.requestFactory(Duration.ofSeconds(2), Duration.ofSeconds(5)))
                .baseUrl(orderServiceUrl)
                .build();
        this.internalApiKey = internalApiKey;
    }

    public void requireViewAccess(Authentication authentication, String fileUrl) {
        if (authentication == null) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Authentication is required.");
        }

        UUID userId;
        try {
            userId = UUID.fromString(authentication.getName());
        } catch (IllegalArgumentException exception) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Authenticated user is invalid.");
        }
        String roles = authentication.getAuthorities().stream()
                .map(authority -> authority.getAuthority().replaceFirst("^ROLE_", ""))
                .collect(Collectors.joining(","));

        try {
            Map<?, ?> result = restClient.get()
                    .uri(uriBuilder -> uriBuilder
                            .path("/api/v1/orders/internal/evidence-access")
                            .queryParam("fileUrl", fileUrl)
                            .queryParam("userId", userId)
                            .queryParam("roles", roles)
                            .build())
                    .header(JwtAuthenticationFilter.INTERNAL_API_KEY_HEADER, internalApiKey)
                    .retrieve()
                    .body(Map.class);
            if (result == null || !Boolean.TRUE.equals(result.get("authorized"))) {
                throw new ResponseStatusException(HttpStatus.FORBIDDEN, "You cannot view this evidence.");
            }
        } catch (ResponseStatusException exception) {
            throw exception;
        } catch (Exception exception) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Evidence authorization is temporarily unavailable.");
        }
    }
}
