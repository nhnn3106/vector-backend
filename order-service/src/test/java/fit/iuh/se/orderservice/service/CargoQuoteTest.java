package fit.iuh.se.orderservice.service;

import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.entities.PricingQuote;
import fit.iuh.se.orderservice.enums.ServiceType;
import fit.iuh.se.orderservice.enums.TemperatureRequirement;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ConflictException;
import fit.iuh.se.orderservice.repositories.PricingQuoteRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

/** Hàng lạnh / dễ vỡ trong báo giá (PLAN_XeChuyenDung_HangDacThu.md, Phase 3). */
class CargoQuoteTest {
    private final UUID customerId = UUID.randomUUID();
    private final Map<UUID, PricingQuote> store = new HashMap<>();
    private QuotedPriceService service;

    private static PricingPackageRequest pkg(TemperatureRequirement t, boolean fragile, int quantity) {
        return PricingPackageRequest.builder().weight(5.0).length(30.0).width(30.0).height(30.0)
                .quantity(quantity).isFragile(fragile).temperatureRequirement(t).build();
    }

    private static PricingQuoteRequest request(PricingPackageRequest... packages) {
        return PricingQuoteRequest.builder()
                .pickup(PricingLocationRequest.builder().latitude(10.77).longitude(106.70).build())
                .dropoff(PricingLocationRequest.builder().latitude(10.80).longitude(106.66).build())
                .serviceType(ServiceType.STANDARD)
                .packages(List.of(packages))
                .build();
    }

    @BeforeEach
    void setUp() {
        PricingQuoteService pricing = mock(PricingQuoteService.class);
        when(pricing.getQuote(any())).thenAnswer(inv -> {
            PricingQuoteRequest r = inv.getArgument(0);
            return PricingQuoteResponse.builder()
                    .shippingFee(new BigDecimal("83000"))
                    .temperatureRequirement(CargoPricing.temperatureOf(r.getPackages()))
                    .fragileUnits(CargoPricing.fragileUnitsOf(r.getPackages()))
                    .cargoFee(new BigDecimal("18000"))
                    .fragileFee(new BigDecimal("5000"))
                    .build();
        });
        PricingQuoteRepository repository = mock(PricingQuoteRepository.class);
        when(repository.save(any())).thenAnswer(inv -> {
            PricingQuote quote = inv.getArgument(0);
            quote.setId(UUID.randomUUID());
            store.put(quote.getId(), quote);
            return quote;
        });
        when(repository.findById(any())).thenAnswer(inv -> Optional.ofNullable(store.get(inv.<UUID>getArgument(0))));
        service = new QuotedPriceService(pricing, repository, 10);
        service.setClock(Clock.fixed(Instant.parse("2026-10-03T06:00:00Z"), ZoneOffset.UTC));
    }

    @Test
    void cargoFlagsAreDerivedFromPackages() {
        PricingQuoteRequest r = request(pkg(TemperatureRequirement.FROZEN, true, 2), pkg(TemperatureRequirement.FROZEN, false, 3));
        assertEquals(TemperatureRequirement.FROZEN, CargoPricing.temperatureOf(r.getPackages()));
        assertEquals(2, CargoPricing.fragileUnitsOf(r.getPackages()));
        assertEquals(TemperatureRequirement.AMBIENT, CargoPricing.temperatureOf(List.of(pkg(null, false, 1))));
    }

    @Test
    void mixedTemperaturesCannotBeQuoted() {
        assertThrows(BadRequestException.class, () -> CargoPricing.temperatureOf(
                List.of(pkg(TemperatureRequirement.FROZEN, false, 1), pkg(TemperatureRequirement.AMBIENT, false, 1))));
    }

    @Test
    void lockedQuoteKeepsCargoBreakdown() {
        PricingQuoteRequest frozen = request(pkg(TemperatureRequirement.FROZEN, true, 1));
        PricingQuoteResponse quoted = service.quote(frozen, customerId);

        PricingQuoteResponse forOrder = service.forOrder(quoted.getQuoteId(), customerId, frozen);

        assertEquals(TemperatureRequirement.FROZEN, forOrder.getTemperatureRequirement());
        assertEquals(1, forOrder.getFragileUnits());
        assertEquals(0, new BigDecimal("18000").compareTo(forOrder.getCargoFee()));
        assertEquals(0, new BigDecimal("5000").compareTo(forOrder.getFragileFee()));
    }

    @Test
    void quoteForOrdinaryCargoCannotBeUsedForAColdOrder() {
        PricingQuoteResponse quoted = service.quote(request(pkg(TemperatureRequirement.AMBIENT, false, 1)), customerId);
        ConflictException error = assertThrows(ConflictException.class, () ->
                service.forOrder(quoted.getQuoteId(), customerId, request(pkg(TemperatureRequirement.FROZEN, false, 1))));
        assertTrue(error.getMessage().contains("loại hàng"), error.getMessage());
    }

    @Test
    void addingAFragileUnitAfterQuotingIsRejected() {
        PricingQuoteResponse quoted = service.quote(request(pkg(TemperatureRequirement.CHILLED, true, 1)), customerId);
        assertThrows(ConflictException.class, () ->
                service.forOrder(quoted.getQuoteId(), customerId, request(pkg(TemperatureRequirement.CHILLED, true, 2))));
    }

    @Test
    void oldQuoteWithoutCargoColumnsCountsAsOrdinary() {
        PricingQuoteResponse quoted = service.quote(request(pkg(null, false, 1)), customerId);
        PricingQuote stored = store.get(quoted.getQuoteId());
        stored.setTemperatureRequirement(null);
        stored.setFragileUnits(null);
        assertDoesNotThrow(() -> service.forOrder(quoted.getQuoteId(), customerId, request(pkg(null, false, 1))));
    }

    private ColdChainAvailability availability(Object[] vehicles) {
        RestTemplate rest = mock(RestTemplate.class);
        when(rest.getForObject(anyString(), eq(Object[].class))).thenReturn(vehicles);
        ColdChainAvailability check = new ColdChainAvailability(rest);
        ReflectionTestUtils.setField(check, "fleetServiceUrl", "http://fleet");
        return check;
    }

    private static Map<String, Object> vehicle(String refrigeration, boolean verified) {
        return Map.of("status", "ACTIVE", "refrigeration", refrigeration, "refrigerationVerified", verified);
    }

    @Test
    void warnsOnlyWhenNoSuitableVerifiedColdVehicleExists() {
        Object[] chilledOnly = {vehicle("CHILLED", true), vehicle("FROZEN", false)};
        assertTrue(availability(chilledOnly).warningFor(TemperatureRequirement.FROZEN).isPresent());
        assertTrue(availability(chilledOnly).warningFor(TemperatureRequirement.CHILLED).isEmpty());
        // Xe đông lạnh chở được cả hàng mát.
        assertTrue(availability(new Object[]{vehicle("FROZEN", true)}).warningFor(TemperatureRequirement.CHILLED).isEmpty());
        assertTrue(availability(new Object[]{}).warningFor(TemperatureRequirement.AMBIENT).isEmpty());
    }

    @Test
    void fleetOutageDoesNotBreakTheQuote() {
        RestTemplate rest = mock(RestTemplate.class);
        when(rest.getForObject(anyString(), eq(Object[].class))).thenThrow(new ResourceAccessException("down"));
        ColdChainAvailability check = new ColdChainAvailability(rest);
        ReflectionTestUtils.setField(check, "fleetServiceUrl", "http://fleet");
        assertTrue(check.warningFor(TemperatureRequirement.FROZEN).isEmpty());
    }
}
