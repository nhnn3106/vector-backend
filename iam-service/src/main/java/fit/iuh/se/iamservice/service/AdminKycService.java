package fit.iuh.se.iamservice.service;

import fit.iuh.se.iamservice.dto.request.VerifyRequest;
import fit.iuh.se.iamservice.dto.response.DriverKycResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseKycResponse;
import fit.iuh.se.iamservice.model.VerifyStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;

import java.util.UUID;

public interface AdminKycService {
    Page<DriverKycResponse> getDrivers(VerifyStatus status, Pageable pageable);
    Page<EnterpriseKycResponse> getEnterprises(VerifyStatus status, Pageable pageable);
    
    DriverKycResponse verifyDriver(UUID driverId, VerifyRequest request, UUID adminId);
    EnterpriseKycResponse verifyEnterprise(UUID enterpriseId, VerifyRequest request, UUID adminId);
}
