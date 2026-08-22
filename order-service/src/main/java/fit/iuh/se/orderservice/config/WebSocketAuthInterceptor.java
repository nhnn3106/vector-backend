package fit.iuh.se.orderservice.config;

import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;

/**
 * STOMP Channel Interceptor: validates the JWT token sent as a STOMP header
 * on every CONNECT or SUBSCRIBE frame. Clients must include the token as:
 *   STOMP header: Authorization: Bearer <token>
 * If the token is missing or invalid, the message is rejected.
 */
@Slf4j
@Component
public class WebSocketAuthInterceptor implements ChannelInterceptor {

    private final SecretKey jwtSecretKey;

    public WebSocketAuthInterceptor(@Value("${app.jwt.secret}") String jwtSecret) {
        this.jwtSecretKey = Keys.hmacShaKeyFor(jwtSecret.getBytes());
    }

    @Override
    public Message<?> preSend(Message<?> message, MessageChannel channel) {
        StompHeaderAccessor accessor = MessageHeaderAccessor.getAccessor(message, StompHeaderAccessor.class);

        if (accessor == null) return message;

        StompCommand command = accessor.getCommand();

        // Only validate on CONNECT and SUBSCRIBE frames
        if (StompCommand.CONNECT.equals(command) || StompCommand.SUBSCRIBE.equals(command)) {
            String authHeader = accessor.getFirstNativeHeader("Authorization");

            if (authHeader == null || !authHeader.startsWith("Bearer ")) {
                log.warn("[WS Auth] Missing or malformed Authorization header. Command: {}", command);
                throw new IllegalArgumentException("Missing or invalid Authorization header");
            }

            String token = authHeader.substring(7);

            try {
                Jwts.parser()
                        .verifyWith(jwtSecretKey)
                        .build()
                        .parseSignedClaims(token);
                log.debug("[WS Auth] Token validated successfully for command: {}", command);
            } catch (JwtException | IllegalArgumentException e) {
                log.warn("[WS Auth] Invalid JWT token: {}", e.getMessage());
                throw new IllegalArgumentException("Invalid or expired JWT token");
            }
        }

        return message;
    }
}
