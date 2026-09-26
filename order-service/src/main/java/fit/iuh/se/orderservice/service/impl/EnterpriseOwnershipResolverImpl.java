package fit.iuh.se.orderservice.service.impl;

import fit.iuh.se.orderservice.dto.response.ApiResponse;
import fit.iuh.se.orderservice.dto.response.EnterpriseOwnerResponse;
import fit.iuh.se.orderservice.exception.BadRequestException;
import fit.iuh.se.orderservice.exception.ForbiddenException;
import fit.iuh.se.orderservice.exception.PricingUnavailableException;
import fit.iuh.se.orderservice.service.EnterpriseOwnershipResolver;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.util.UUID;

@Service
@RequiredArgsConstructor
public class EnterpriseOwnershipResolverImpl implements EnterpriseOwnershipResolver {
    private final RestTemplate restTemplate;

    @Value("${iam-service.url:http://localhost:8081}")
    private String iamServiceBaseUrl;

    @Override
    public UUID resolveOwnerUserId(UUID enterpriseId, String authorizationHeader) {
        if (enterpriseId == null) {
            throw new BadRequestException("Enterprise ID is required.");
        }
        if (!StringUtils.hasText(authorizationHeader) || !authorizationHeader.startsWith("Bearer ")) {
            throw new ForbiddenException("A verified enterprise session is required to create an order.");
        }

        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.AUTHORIZATION, authorizationHeader);
        String url = iamServiceBaseUrl + "/v1/enterprises/" + enterpriseId + "/owner";
        try {
            ResponseEntity<ApiResponse<EnterpriseOwnerResponse>> response = restTemplate.exchange(
                    url,
                    HttpMethod.GET,
                    new HttpEntity<>(headers),
                    new ParameterizedTypeReference<>() {});
            EnterpriseOwnerResponse owner = response.getBody() != null ? response.getBody().getData() : null;
            if (owner == null || owner.getEnterpriseId() == null || owner.getUserId() == null
                    || !enterpriseId.equals(owner.getEnterpriseId())) {
                throw new PricingUnavailableException("Enterprise ownership lookup returned an invalid response.");
            }
            // Chỉ doanh nghiệp đã được admin duyệt KYC mới được tạo đơn.
            if (!"APPROVED".equals(owner.getVerifyStatus())) {
                throw new ForbiddenException("REJECTED".equals(owner.getVerifyStatus())
                        ? "Hồ sơ doanh nghiệp đã bị từ chối. Vui lòng nộp lại hồ sơ trong trang Tài khoản để được duyệt trước khi tạo đơn."
                        : "Hồ sơ doanh nghiệp đang chờ duyệt. Bạn có thể tạo đơn sau khi hồ sơ được duyệt.");
            }
            return owner.getUserId();
        } catch (HttpStatusCodeException exception) {
            int status = exception.getStatusCode().value();
            if (status == 400 || status == 404) {
                throw new BadRequestException("The selected enterprise cannot create an order.");
            }
            if (status == 401 || status == 403) {
                throw new ForbiddenException("You are not allowed to create an order for this enterprise.");
            }
            throw new PricingUnavailableException("Enterprise ownership lookup is temporarily unavailable.", exception);
        } catch (ResourceAccessException exception) {
            throw new PricingUnavailableException("Enterprise ownership lookup is temporarily unavailable.", exception);
        } catch (RestClientException exception) {
            throw new PricingUnavailableException("Enterprise ownership lookup is temporarily unavailable.", exception);
        }
    }
}
