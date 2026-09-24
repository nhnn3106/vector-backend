package fit.iuh.se.storageservice.service;

import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class S3ServiceEvidenceIdempotencyTest {
    @Test
    void oneOperationAlwaysTargetsOneEvidenceObjectWithoutCallingS3() {
        try (S3Presigner presigner = S3Presigner.builder()
                .region(Region.AP_SOUTHEAST_1)
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("test-key", "test-secret")))
                .build()) {
            S3Service service = new S3Service(presigner);
            ReflectionTestUtils.setField(service, "bucketName", "test-evidence-bucket");
            ReflectionTestUtils.setField(service, "region", "ap-southeast-1");
            String userId = "00000000-0000-4000-8000-000000000001";
            UUID operation = UUID.fromString("00000000-0000-4000-8000-000000000002");

            var first = service.generateEvidencePresignedUrl("image/jpeg", "delivery", userId, operation);
            var retry = service.generateEvidencePresignedUrl("image/jpeg", "delivery", userId, operation);
            var another = service.generateEvidencePresignedUrl("image/jpeg", "delivery", userId, UUID.randomUUID());

            assertEquals(first.fileUrl(), retry.fileUrl());
            assertEquals(first.uploadUrl().split("\\?", 2)[0], retry.uploadUrl().split("\\?", 2)[0]);
            assertNotEquals(first.fileUrl(), another.fileUrl());
            assertThrows(IllegalArgumentException.class,
                    () -> service.generateEvidencePresignedUrl("application/pdf", "delivery", userId, operation));
        }
    }
}
