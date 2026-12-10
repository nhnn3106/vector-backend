package fit.iuh.se.storageservice.service;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest;
import software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest;

import java.time.Duration;
import java.util.UUID;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Service
public class S3Service {

    private static final Logger log = LoggerFactory.getLogger(S3Service.class);

    private static final String EVIDENCE_KEY_PREFIX = "evidences/";
    /** Thư mục giấy tờ KYC: CCCD, GPLX, giấy đăng kiểm của tài xế và giấy phép kinh doanh. */
    private static final java.util.List<String> KYC_KEY_PREFIXES = java.util.List.of(
            "driver-portraits/", "driver-national-ids/", "driver-licenses/", "vehicle-registrations/",
            "business-licenses/", "registration/business-licenses/");

    /** Loại tệp được phép tải lên qua presigned URL, kèm đuôi file do server quyết định. */
    private static final java.util.Map<String, String> ALLOWED_UPLOAD_CONTENT_TYPES = java.util.Map.of(
            "image/jpeg", ".jpg",
            "image/png", ".png",
            "image/webp", ".webp",
            "application/pdf", ".pdf");

    private final S3Presigner s3Presigner;
    /** Đọc file về server để trả thẳng cho admin, không đưa link S3 ra trình duyệt. Null trong test. */
    private final software.amazon.awssdk.services.s3.S3Client s3Client;

    @Value("${S3_BUCKET_NAME:your_bucket_name_here}")
    private String bucketName;

    @Value("${AWS_REGION:ap-southeast-1}")
    private String region;

    public S3Service(S3Presigner s3Presigner) {
        this(s3Presigner, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public S3Service(S3Presigner s3Presigner, software.amazon.awssdk.services.s3.S3Client s3Client) {
        this.s3Presigner = s3Presigner;
        this.s3Client = s3Client;
    }

    /**
     * Sinh ra một Presigned URL cho phép Frontend upload trực tiếp lên S3.
     * @param fileName Tên file gốc (để trích xuất extension)
     * @param contentType Loại MIME của file (ví dụ: application/pdf)
     * @param folderPrefix Tiền tố thư mục (ví dụ: business-licenses, driver-licenses)
     * @param userId (Tùy chọn) ID của user/driver để phân loại thư mục
     * @return URL có thể dùng để PUT file lên
     */
    public PresignedUrlResponse generatePresignedUrl(String fileName, String contentType, String folderPrefix, String userId) {
        // Chỉ nhận ảnh/PDF: contentType do client gửi được ký thẳng vào URL PUT, nên nếu để
        // tự do thì có thể tải file text/html lên rồi bắt admin mở (XSS lưu trữ). Đuôi file
        // do server suy ra từ loại đã kiểm, không lấy từ fileName của client.
        String normalizedContentType = contentType == null ? "" : contentType.trim().toLowerCase(java.util.Locale.ROOT);
        String extension = ALLOWED_UPLOAD_CONTENT_TYPES.get(normalizedContentType);
        if (extension == null) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.BAD_REQUEST,
                    "Chỉ nhận ảnh JPEG, PNG, WEBP hoặc PDF");
        }
        contentType = normalizedContentType;

        String pathPrefix = folderPrefix;
        if (userId != null && !userId.trim().isEmpty()) {
            pathPrefix = folderPrefix + "/" + userId;
        }
        
        String uniqueFileName = pathPrefix + "/" + UUID.randomUUID() + extension;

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

    /**
     * Stable object key for an outbox operation. Repeating a presign request
     * after a process crash targets the same object instead of creating a
     * second orphaned POD photo. The client generates a random UUID once.
     */
    public PresignedUrlResponse generateEvidencePresignedUrl(
            String contentType, String evidenceType, String userId, UUID operationId) {
        if (!"pickup".equals(evidenceType) && !"delivery".equals(evidenceType)) {
            throw new IllegalArgumentException("Unsupported evidence type");
        }
        if (userId == null || !userId.matches("[0-9a-fA-F-]{36}")) {
            throw new IllegalArgumentException("An IAM user UUID is required");
        }
        if (!"image/jpeg".equals(contentType) && !"image/png".equals(contentType)) {
            throw new IllegalArgumentException("Only JPEG or PNG evidence is supported");
        }
        String extension = "image/png".equals(contentType) ? ".png" : ".jpg";
        String key = EVIDENCE_KEY_PREFIX + evidenceType + "/" + userId + "/" + operationId + extension;
        PutObjectRequest objectRequest = PutObjectRequest.builder()
                .bucket(bucketName).key(key).contentType(contentType).build();
        PutObjectPresignRequest presignRequest = PutObjectPresignRequest.builder()
                .signatureDuration(Duration.ofMinutes(10))
                .putObjectRequest(objectRequest).build();
        String uploadUrl = s3Presigner.presignPutObject(presignRequest).url().toString();
        String fileUrl = String.format("https://%s.s3.%s.amazonaws.com/%s", bucketName, region, key);
        return new PresignedUrlResponse(uploadUrl, fileUrl);
    }

    /**
     * Đổi URL S3 gốc của ảnh bằng chứng thành URL đọc có hạn. Bucket là private
     * nên URL gốc không xem được trực tiếp từ trình duyệt.
     *
     * Chỉ ký cho đúng bucket và prefix {@code evidences/}, để endpoint này không
     * bị dùng lấy giấy tờ tài xế hay giấy phép kinh doanh.
     */
    public String generateEvidenceViewUrl(String fileUrl) {
        String key = bucketKeyOf(fileUrl);
        if (!key.startsWith(EVIDENCE_KEY_PREFIX)) {
            throw new IllegalArgumentException("Chỉ hỗ trợ ảnh bằng chứng");
        }
        return presignGet(key);
    }

    /**
     * URL đọc có hạn cho giấy tờ KYC (chỉ admin gọi, xem UploadController).
     * Giới hạn đúng các thư mục giấy tờ, không mở ra ảnh bằng chứng hay thư mục khác.
     */
    public String generateKycDocumentViewUrl(String fileUrl) {
        String key = bucketKeyOf(fileUrl);
        if (KYC_KEY_PREFIXES.stream().noneMatch(key::startsWith)) {
            throw new IllegalArgumentException("Chỉ hỗ trợ ảnh giấy tờ KYC");
        }
        return presignGet(key);
    }

    /**
     * Nội dung giấy tờ KYC (chỉ admin gọi). Server tự đọc từ S3 rồi trả về, nên trình
     * duyệt chỉ thấy link nội bộ thay vì URL S3 đã ký (lộ bucket, khoá truy cập, chữ ký).
     */
    public StoredFile readKycDocument(String fileUrl) {
        String key = bucketKeyOf(fileUrl);
        if (KYC_KEY_PREFIXES.stream().noneMatch(key::startsWith)) {
            throw new IllegalArgumentException("Chỉ hỗ trợ giấy tờ KYC");
        }
        software.amazon.awssdk.core.ResponseBytes<software.amazon.awssdk.services.s3.model.GetObjectResponse> object =
                s3Client.getObjectAsBytes(GetObjectRequest.builder().bucket(bucketName).key(key).build());
        // File cũ có thể đã được tải lên với loại tuỳ ý: chỉ trả lại loại nằm trong whitelist,
        // còn lại ép về octet-stream để trình duyệt không chạy nó như trang web.
        String contentType = object.response().contentType();
        String normalized = contentType == null ? "" : contentType.trim().toLowerCase(java.util.Locale.ROOT);
        if (!ALLOWED_UPLOAD_CONTENT_TYPES.containsKey(normalized)) {
            contentType = key.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
        } else {
            contentType = normalized;
        }
        return new StoredFile(object.asByteArray(), contentType);
    }

    public record StoredFile(byte[] bytes, String contentType) {}

    /** Ảnh gốc tài xế vừa PUT: evidences/{pickup|delivery}/{userId}/{uuid}.{jpg|png}. */
    private static final java.util.regex.Pattern ORIGINAL_EVIDENCE_KEY = java.util.regex.Pattern.compile(
            "evidences/(pickup|delivery)/([0-9a-fA-F-]{36})/([0-9a-fA-F-]{36})\\.(jpg|png)");

    /**
     * Key ảnh bằng chứng gốc của đúng tài xế {@code userId}, hoặc lỗi nếu URL
     * không phải ảnh gốc của người đó (ảnh người khác, ảnh đã đóng dấu, thư mục khác).
     */
    public String ownedOriginalEvidenceKey(String fileUrl, String userId) {
        String key = bucketKeyOf(fileUrl);
        java.util.regex.Matcher matcher = ORIGINAL_EVIDENCE_KEY.matcher(key);
        if (!matcher.matches() || !matcher.group(2).equalsIgnoreCase(userId)) {
            throw new IllegalArgumentException("Không phải ảnh bằng chứng gốc của tài xế này");
        }
        return key;
    }

    /** Ảnh đã đóng dấu nằm cạnh ảnh gốc, luôn là JPEG: .../{uuid}-stamped.jpg. */
    public static String stampedKeyOf(String originalKey) {
        return originalKey.substring(0, originalKey.lastIndexOf('.')) + "-stamped.jpg";
    }

    public String fileUrlOf(String key) {
        return String.format("https://%s.s3.%s.amazonaws.com/%s", bucketName, region, key);
    }

    public boolean evidenceExists(String key) {
        try {
            s3Client.headObject(software.amazon.awssdk.services.s3.model.HeadObjectRequest.builder()
                    .bucket(bucketName).key(key).build());
            return true;
        } catch (software.amazon.awssdk.services.s3.model.NoSuchKeyException e) {
            return false;
        } catch (software.amazon.awssdk.services.s3.model.S3Exception e) {
            if (e.statusCode() == 404) {
                return false;
            }
            throw e;
        }
    }

    /** Đọc ảnh bằng chứng; ảnh lớn hơn {@code maxBytes} bị từ chối trước khi tải về. */
    public byte[] readEvidence(String key, long maxBytes) {
        var head = s3Client.headObject(software.amazon.awssdk.services.s3.model.HeadObjectRequest.builder()
                .bucket(bucketName).key(key).build());
        if (head.contentLength() != null && head.contentLength() > maxBytes) {
            throw new EvidenceTooLargeException(head.contentLength());
        }
        return s3Client.getObjectAsBytes(GetObjectRequest.builder().bucket(bucketName).key(key).build())
                .asByteArray();
    }

    public void putEvidenceJpeg(String key, byte[] bytes) {
        s3Client.putObject(PutObjectRequest.builder().bucket(bucketName).key(key).contentType("image/jpeg").build(),
                software.amazon.awssdk.core.sync.RequestBody.fromBytes(bytes));
    }

    public static class EvidenceTooLargeException extends RuntimeException {
        public EvidenceTooLargeException(long size) {
            super("Ảnh quá lớn: " + size + " byte");
        }
    }

    /** URL đọc có hạn cho một ảnh trong đúng thư mục {@code requiredPrefix}. */
    public String generateViewUrl(String fileUrl, String requiredPrefix) {
        String key = bucketKeyOf(fileUrl);
        if (!key.startsWith(requiredPrefix)) {
            throw new IllegalArgumentException("Ảnh không thuộc thư mục " + requiredPrefix);
        }
        return presignGet(key);
    }

    private String bucketKeyOf(String fileUrl) {
        String urlPrefix = String.format("https://%s.s3.%s.amazonaws.com/", bucketName, region);
        if (fileUrl == null || !fileUrl.startsWith(urlPrefix)) {
            throw new IllegalArgumentException("URL không thuộc bucket lưu trữ");
        }
        String key = fileUrl.substring(urlPrefix.length());
        int query = key.indexOf('?');
        if (query >= 0) {
            key = key.substring(0, query);
        }
        if (key.contains("..")) {
            throw new IllegalArgumentException("URL không hợp lệ");
        }
        return key;
    }

    private String presignGet(String key) {
        GetObjectPresignRequest presignRequest = GetObjectPresignRequest.builder()
                .signatureDuration(Duration.ofMinutes(15))
                .getObjectRequest(GetObjectRequest.builder().bucket(bucketName).key(key).build())
                .build();
        return s3Presigner.presignGetObject(presignRequest).url().toString();
    }

    public record PresignedUrlResponse(String uploadUrl, String fileUrl) {}
}
