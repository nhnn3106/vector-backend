package fit.iuh.se.iamservice.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;

/**
 * Xac minh SDT qua Firebase Phone Auth: client tu gui/nhap ma SMS bang Firebase SDK,
 * roi gui Firebase ID token len day. Kiem chu ky bang khoa cong khai cua Google
 * (khong can service account), dung project, dang nhap bang "phone" va vua moi xac
 * minh (auth_time) - token cu bi lo khong dung lai duoc sau MAX_AUTH_AGE.
 */
@Service
public class FirebasePhoneTokenVerifier {

    private static final String JWK_SET_URI =
            "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
    private static final Duration MAX_AUTH_AGE = Duration.ofMinutes(10);

    private final String projectId;
    private volatile JwtDecoder decoder;

    public FirebasePhoneTokenVerifier(@Value("${app.firebase.project-id:}") String projectId) {
        this.projectId = projectId == null ? "" : projectId.trim();
    }

    /**
     * Tra ve SDT (dang 0xxxxxxxxx) da duoc Firebase xac minh.
     *
     * @throws InvalidPhoneTokenException khi token sai, het han, khac project hoac khong phai dang nhap bang SDT
     */
    public String verifyPhoneNumber(String idToken) {
        Jwt jwt;
        try {
            jwt = decoder().decode(idToken);
        } catch (JwtException exception) {
            throw new InvalidPhoneTokenException("Invalid Firebase ID token", exception);
        }

        Object firebaseClaim = jwt.getClaims().get("firebase");
        Object provider = firebaseClaim instanceof Map<?, ?> map ? map.get("sign_in_provider") : null;
        if (!"phone".equals(provider)) {
            throw new InvalidPhoneTokenException("Firebase token was not issued by phone sign-in");
        }

        Object authTime = jwt.getClaims().get("auth_time");
        if (!(authTime instanceof Number seconds)
                || Instant.ofEpochSecond(seconds.longValue()).isBefore(Instant.now().minus(MAX_AUTH_AGE))) {
            throw new InvalidPhoneTokenException("Phone verification is too old");
        }

        String phone = jwt.getClaimAsString("phone_number");
        if (phone == null || phone.isBlank()) {
            throw new InvalidPhoneTokenException("Firebase token has no phone number");
        }
        return toNationalFormat(phone);
    }

    /** +84912345678 / 84912345678 / 0912345678 -> 0912345678 (dang luu trong DB). */
    public static String toNationalFormat(String phone) {
        if (phone == null) {
            return null;
        }
        String trimmed = phone.trim().replace(" ", "");
        if (trimmed.startsWith("+84")) {
            return "0" + trimmed.substring(3);
        }
        if (trimmed.startsWith("84") && trimmed.length() == 11) {
            return "0" + trimmed.substring(2);
        }
        return trimmed;
    }

    private JwtDecoder decoder() {
        if (projectId.isEmpty()) {
            throw new IllegalStateException("FIREBASE_PROJECT_ID is not configured");
        }
        JwtDecoder current = decoder;
        if (current == null) {
            synchronized (this) {
                if (decoder == null) {
                    NimbusJwtDecoder nimbus = NimbusJwtDecoder.withJwkSetUri(JWK_SET_URI).build();
                    nimbus.setJwtValidator(new DelegatingOAuth2TokenValidator<>(
                            JwtValidators.createDefaultWithIssuer("https://securetoken.google.com/" + projectId),
                            token -> token.getAudience() != null && token.getAudience().contains(projectId)
                                    ? OAuth2TokenValidatorResult.success()
                                    : OAuth2TokenValidatorResult.failure(
                                            new OAuth2Error("invalid_token", "Wrong Firebase project", null))));
                    decoder = nimbus;
                }
                current = decoder;
            }
        }
        return current;
    }

    public static class InvalidPhoneTokenException extends RuntimeException {
        public InvalidPhoneTokenException(String message) {
            super(message);
        }

        public InvalidPhoneTokenException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
