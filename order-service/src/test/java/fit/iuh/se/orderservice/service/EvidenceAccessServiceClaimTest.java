package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.entities.claim.ParcelClaim;
import fit.iuh.se.orderservice.repositories.OrderHistoryRepository;
import fit.iuh.se.orderservice.repositories.OrderRepository;
import fit.iuh.se.orderservice.repositories.ParcelClaimRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class EvidenceAccessServiceClaimTest {

    private static final String URL =
            "https://bucket.s3.ap-southeast-1.amazonaws.com/evidences/claims/biz/photo.jpg";

    private final UUID owner = UUID.randomUUID();
    private ParcelClaimRepository claims;
    private EvidenceAccessService service;

    @BeforeEach
    void setUp() {
        OrderHistoryRepository histories = mock(OrderHistoryRepository.class);
        when(histories.findFirstByEvidenceImageUrl(anyString())).thenReturn(Optional.empty());
        claims = mock(ParcelClaimRepository.class);
        ParcelClaim claim = new ParcelClaim();
        claim.setBusinessUserId(owner);
        claim.setEvidenceUrls("[\"" + URL + "\"]");
        when(claims.findByEvidenceUrlsContaining(URL)).thenReturn(List.of(claim));
        service = new EvidenceAccessService(histories, mock(OrderRepository.class),
                mock(FleetDriverResolver.class), claims);
    }

    @Test
    void claimOwnerCanViewOwnClaimPhoto() {
        assertThat(service.canView(URL, owner, Set.of("BUSINESS"))).isTrue();
    }

    @Test
    void otherBusinessCannotViewClaimPhoto() {
        assertThat(service.canView(URL, UUID.randomUUID(), Set.of("BUSINESS"))).isFalse();
    }

    @Test
    void adminCanViewAnyClaimPhoto() {
        assertThat(service.canView(URL, UUID.randomUUID(), Set.of("SUPER_ADMIN"))).isTrue();
    }

    @Test
    void driverCannotViewClaimPhoto() {
        assertThat(service.canView(URL, owner, Set.of("DRIVER"))).isFalse();
    }

    @Test
    void substringMatchIsNotEnough() {
        String prefix = URL.substring(0, URL.length() - 4);
        List<ParcelClaim> candidates = claims.findByEvidenceUrlsContaining(URL);
        when(claims.findByEvidenceUrlsContaining(prefix)).thenReturn(candidates);
        assertThat(service.canView(prefix, owner, Set.of("BUSINESS"))).isFalse();
    }
}
