package fit.iuh.se.storageservice.service;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;

import java.time.Duration;
import java.util.UUID;

@Slf4j
@Service
public class S3Service {

    private final S3Presigner s3Presigner;

    @Value("${S3_BUCKET_NAME:your_bucket_name_here}")
    private String bucketName;

    @Value("${AWS_REGION:ap-southeast-1}")
    private String region;

    public S3Service(S3Presigner s3Presigner) {
        this.s3Presigner = s3Presigner;
    }

    /**
     * Sinh ra một Presigned URL cho phép Frontend upload trực tiếp lên S3.
     * @param fileName Tên file gốc (để trích xuất extension)
     * @param contentType Loại MIME của file (ví dụ: application/pdf)
     * @return URL có thể dùng để PUT file lên
     */
    public PresignedUrlResponse generatePresignedUrl(String fileName, String contentType) {
        // Sinh tên file duy nhất tránh trùng lặp
        String extension = "";
        if (fileName != null && fileName.contains(".")) {
            extension = fileName.substring(fileName.lastIndexOf("."));
        }
        String uniqueFileName = "business-licenses/" + UUID.randomUUID() + extension;

        try {
            PutObjectRequest objectRequest = PutObjectRequest.builder()
                    .bucket(bucketName)
                    .key(uniqueFileName)
                    .contentType(contentType)
                    .build();

            PutObjectPresignRequest presignRequest = PutObjectPresignRequest.builder()
                    .signatureDuration(Duration.ofMinutes(10)) // URL có hiệu lực 10 phút
                    .putObjectRequest(objectRequest)
                    .build();

            PresignedPutObjectRequest presignedRequest = s3Presigner.presignPutObject(presignRequest);
            
            // Xây dựng URL gốc sau khi upload thành công
            String fileUrl = String.format("https://%s.s3.%s.amazonaws.com/%s", bucketName, region, uniqueFileName);

            return new PresignedUrlResponse(presignedRequest.url().toString(), fileUrl);
        } catch (Exception e) {
            log.error("Lỗi khi tạo Presigned URL: {}", e.getMessage());
            throw new RuntimeException("Could not generate presigned URL", e);
        }
    }

    public record PresignedUrlResponse(String uploadUrl, String fileUrl) {}
}
