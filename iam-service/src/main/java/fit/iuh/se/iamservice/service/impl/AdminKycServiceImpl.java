package fit.iuh.se.iamservice.service.impl;

import fit.iuh.se.iamservice.dto.request.VerifyRequest;
import fit.iuh.se.iamservice.dto.response.DriverKycResponse;
import fit.iuh.se.iamservice.dto.response.EnterpriseKycResponse;
import fit.iuh.se.iamservice.model.Driver;
import fit.iuh.se.iamservice.model.Enterprise;
import fit.iuh.se.iamservice.model.User;
import fit.iuh.se.iamservice.model.VerifyStatus;
import fit.iuh.se.iamservice.repository.DriverRepository;
import fit.iuh.se.iamservice.repository.EnterpriseRepository;
import fit.iuh.se.iamservice.repository.UserRepository;
import fit.iuh.se.iamservice.service.AdminKycService;
import lombok.RequiredArgsConstructor;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class AdminKycServiceImpl implements AdminKycService {

    private final DriverRepository driverRepository;
    private final EnterpriseRepository enterpriseRepository;
    private final UserRepository userRepository;

    @Override
    @Transactional(readOnly = true)
    public Page<DriverKycResponse> getDrivers(VerifyStatus status, Pageable pageable) {
        Page<Driver> drivers = (status != null) 
                ? driverRepository.findByVerifyStatus(status, pageable)
                : driverRepository.findAll(pageable);
        
        return drivers.map(this::mapToDriverResponse);
    }

    @Override
    @Transactional(readOnly = true)
    public Page<EnterpriseKycResponse> getEnterprises(VerifyStatus status, Pageable pageable) {
        Page<Enterprise> enterprises = (status != null)
                ? enterpriseRepository.findByVerifyStatus(status, pageable)
                : enterpriseRepository.findAll(pageable);
        
        return enterprises.map(this::mapToEnterpriseResponse);
    }

    @Override
    @Transactional
    public DriverKycResponse verifyDriver(UUID driverId, VerifyRequest request, UUID adminId) {
        Driver driver = driverRepository.findById(driverId)
                .orElseThrow(() -> new RuntimeException("Driver not found"));
        
        User admin = userRepository.findById(adminId)
                .orElseThrow(() -> new RuntimeException("Admin not found"));

        driver.setVerifyStatus(request.getStatus());
        driver.setRejectReason(request.getRejectReason());
        driver.setVerifiedBy(admin);
        driver.setVerifiedAt(Instant.now());

        Driver savedDriver = driverRepository.save(driver);
        return mapToDriverResponse(savedDriver);
    }

    @Override
    @Transactional
    public EnterpriseKycResponse verifyEnterprise(UUID enterpriseId, VerifyRequest request, UUID adminId) {
        Enterprise enterprise = enterpriseRepository.findById(enterpriseId)
                .orElseThrow(() -> new RuntimeException("Enterprise not found"));

        User admin = userRepository.findById(adminId)
                .orElseThrow(() -> new RuntimeException("Admin not found"));

        enterprise.setVerifyStatus(request.getStatus());
        enterprise.setRejectReason(request.getRejectReason());
        enterprise.setVerifiedBy(admin);
        enterprise.setVerifiedAt(Instant.now());

        Enterprise savedEnterprise = enterpriseRepository.save(enterprise);
        return mapToEnterpriseResponse(savedEnterprise);
    }

    private DriverKycResponse mapToDriverResponse(Driver driver) {
        return DriverKycResponse.builder()
                .id(driver.getId())
                .userId(driver.getUser().getId())
                .phoneNumber(driver.getUser().getPhoneNumber())
                .email(driver.getUser().getEmail())
                .fullName(driver.getFullName())
                .nationalId(driver.getNationalId())
                .nationalIdFrontUrl(driver.getNationalIdFrontUrl())
                .nationalIdBackUrl(driver.getNationalIdBackUrl())
                .licenseNumber(driver.getLicenseNumber())
                .licenseClass(driver.getLicenseClass())
                .licenseFrontUrl(driver.getLicenseFrontUrl())
                .licenseBackUrl(driver.getLicenseBackUrl())
                .verifyStatus(driver.getVerifyStatus())
                .rejectReason(driver.getRejectReason())
                .createdAt(driver.getCreatedAt())
                .updatedAt(driver.getUpdatedAt())
                .build();
    }

    private EnterpriseKycResponse mapToEnterpriseResponse(Enterprise enterprise) {
        return EnterpriseKycResponse.builder()
                .id(enterprise.getId())
                .userId(enterprise.getUser().getId())
                .phoneNumber(enterprise.getUser().getPhoneNumber())
                .email(enterprise.getUser().getEmail())
                .companyLegalName(enterprise.getCompanyLegalName())
                .taxCode(enterprise.getTaxCode())
                .businessLicenseUrl(enterprise.getBusinessLicenseUrl())
                .verifyStatus(enterprise.getVerifyStatus())
                .rejectReason(enterprise.getRejectReason())
                .createdAt(enterprise.getCreatedAt())
                .updatedAt(enterprise.getUpdatedAt())
                .build();
    }
}
