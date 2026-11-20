package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.client.TestGateways;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestTemplate;

import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class FleetDriverResolverTest {

    private final RestTemplate restTemplate = mock(RestTemplate.class);
    private final FleetDriverResolver resolver =
            new FleetDriverResolver(TestGateways.fleet(restTemplate, "http://fleet", "k"));

    @Test
    void resolvesFleetDriverId() {
        UUID user = UUID.randomUUID();
        UUID fleetId = UUID.randomUUID();
        when(restTemplate.getForObject(eq("http://fleet/api/v1/drivers/user/" + user), eq(Map.class)))
                .thenReturn(Map.of("id", fleetId.toString()));
        assertThat(resolver.resolveFleetDriverId(user)).isEqualTo(fleetId);
    }

    @Test
    void notFoundStaysForbiddenAndIsNotRetried() {
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenThrow(HttpClientErrorException.create(HttpStatus.NOT_FOUND, "nf", null, null, null));
        assertThatThrownBy(() -> resolver.resolveFleetDriverId(UUID.randomUUID()))
                .isInstanceOf(ForbiddenException.class);
        verify(restTemplate, times(1)).getForObject(anyString(), eq(Map.class));
    }

    @Test
    void unavailableFleetIsRetriedThenMappedToPricingUnavailable() {
        when(restTemplate.getForObject(anyString(), eq(Map.class)))
                .thenThrow(HttpServerErrorException.create(HttpStatus.SERVICE_UNAVAILABLE, "down", null, null, null));
        assertThatThrownBy(() -> resolver.resolveFleetDriverId(UUID.randomUUID()))
                .isInstanceOf(PricingUnavailableException.class);
        verify(restTemplate, times(3)).getForObject(anyString(), eq(Map.class));
    }
}
