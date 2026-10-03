package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.service.CargoPricing;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;
import fit.iuh.se.orderservice.dto.request.PricingLocationRequest;
import fit.iuh.se.orderservice.dto.request.PricingPackageRequest;
import fit.iuh.se.orderservice.dto.request.PricingQuoteRequest;
import fit.iuh.se.orderservice.dto.response.PricingQuoteResponse;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import fit.iuh.se.orderservice.service.DemandPressureClient;
import fit.iuh.se.orderservice.service.PricingQuoteService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.math.BigDecimal;
import java.util.List;

@Service
public class AiRoutingPricingQuoteService implements PricingQuoteService {

    private final RestClient restClient;
    private final DemandPressureClient demandPressureClient;

    public AiRoutingPricingQuoteService(
            @Value("${ai-routing-service.url:http://localhost:8087}") String aiRoutingServiceUrl,
            DemandPressureClient demandPressureClient) {
        this.demandPressureClient = demandPressureClient;
        this.restClient = RestClient.builder()
                .requestFactory(new org.springframework.http.client.SimpleClientHttpRequestFactory())
                .baseUrl(aiRoutingServiceUrl)
                .build();
    }

    @Override
    public PricingQuoteResponse getQuote(PricingQuoteRequest request) {
        try {
            // Tỉ lệ cầu/cung quanh điểm lấy; rỗng = không thu phụ phí cung – cầu.
            Double demandRatio = demandPressureClient
                    .demandRatio(request.getPickup().getLatitude(), request.getPickup().getLongitude())
                    .orElse(null);
            AiPricingQuoteRequest payload = new AiPricingQuoteRequest(
                    List.of(toAiLocation(request.getPickup()), toAiLocation(request.getDropoff())),
                    request.getServiceType().name(),
                    demandRatio,
                    CargoPricing.temperatureOf(request.getPackages()).name(),
                    CargoPricing.fragileUnitsOf(request.getPackages()));

            AiPricingQuoteResponse response = restClient.post()
                    .uri("/api/v1/pricing/quote")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(payload)
                    .retrieve()
                    .body(AiPricingQuoteResponse.class);

            if (response == null || !response.success() || response.data() == null) {
                throw new PricingUnavailableException("Pricing service returned an invalid quote");
            }

            AiPricingQuoteData quote = response.data();
            int packageCount = request.getPackages().stream().mapToInt(PricingPackageRequest::getQuantity).sum();
            double totalWeightKg = request.getPackages().stream()
                    .mapToDouble(item -> item.getWeight() * item.getQuantity())
                    .sum();
            double totalVolumeCbm = request.getPackages().stream()
                    .mapToDouble(item -> (item.getLength() * item.getWidth() * item.getHeight() / 1_000_000D) * item.getQuantity())
                    .sum();
            return PricingQuoteResponse.builder()
                    .shippingFee(quote.shippingFee())
                    .currency(quote.currency())
                    .distanceKm(quote.distanceKm())
                    .durationMinutes(quote.durationMinutes())
                    .baseFare(quote.baseFare())
                    .distanceFee(quote.distanceFee())
                    .serviceMultiplier(quote.serviceMultiplier())
                    .surgeMultiplier(quote.surgeMultiplier())
                    .surgeFee(quote.surgeFee())
                    .peakTime(quote.isPeakTime())
                    .peakFee(quote.peakFee())
                    .demandFee(quote.demandFee())
                    .demandRatio(quote.demandRatio())
                    .demandSurchargeRate(quote.demandSurchargeRate())
                    .rainFee(quote.rainFee())
                    .rainMmPerHour(quote.rainMmPerHour())
                    .rainSurchargeRate(quote.rainSurchargeRate())
                    .temperatureRequirement(CargoPricing.temperatureOf(request.getPackages()))
                    .cargoMultiplier(quote.cargoMultiplier() != null ? quote.cargoMultiplier() : BigDecimal.ONE)
                    .cargoFee(quote.cargoFee() != null ? quote.cargoFee() : BigDecimal.ZERO)
                    .fragileUnits(CargoPricing.fragileUnitsOf(request.getPackages()))
                    .fragileFee(quote.fragileFee() != null ? quote.fragileFee() : BigDecimal.ZERO)
                    .packageCount(packageCount)
                    .totalWeightKg(totalWeightKg)
                    .totalVolumeCbm(totalVolumeCbm)
                    .build();
        } catch (RestClientException exception) {
            throw new PricingUnavailableException("Pricing service is temporarily unavailable", exception);
        }
    }

    private AiLocation toAiLocation(PricingLocationRequest location) {
        return new AiLocation(location.getLongitude(), location.getLatitude());
    }

    private record AiLocation(Double longitude, Double latitude) {
    }

    private record AiPricingQuoteRequest(
            List<AiLocation> locations,
            @JsonProperty("service_type") String serviceType,
            @JsonProperty("demand_ratio") Double demandRatio,
            @JsonProperty("temperature_requirement") String temperatureRequirement,
            @JsonProperty("fragile_units") int fragileUnits) {
        @JsonProperty("service_type")
        @Override
        public String serviceType() {
            return serviceType;
        }

        @JsonProperty("demand_ratio")
        @Override
        public Double demandRatio() {
            return demandRatio;
        }

        @JsonProperty("temperature_requirement")
        @Override
        public String temperatureRequirement() {
            return temperatureRequirement;
        }

        @JsonProperty("fragile_units")
        @Override
        public int fragileUnits() {
            return fragileUnits;
        }
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record AiPricingQuoteResponse(boolean success, AiPricingQuoteData data) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    private record AiPricingQuoteData(
            BigDecimal shippingFee,
            String currency,
            Double distanceKm,
            Double durationMinutes,
            BigDecimal baseFare,
            BigDecimal distanceFee,
            BigDecimal serviceMultiplier,
            BigDecimal surgeMultiplier,
            BigDecimal surgeFee,
            boolean isPeakTime,
            BigDecimal peakFee,
            BigDecimal demandFee,
            Double demandRatio,
            BigDecimal demandSurchargeRate,
            BigDecimal rainFee,
            Double rainMmPerHour,
            BigDecimal rainSurchargeRate,
            BigDecimal cargoMultiplier,
            BigDecimal cargoFee,
            BigDecimal fragileFee) {
    }
}
