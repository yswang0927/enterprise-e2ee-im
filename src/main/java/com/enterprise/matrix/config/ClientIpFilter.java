package com.enterprise.matrix.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

/**
 * Resolves the effective client IP once per HTTP request and stores it in ClientIpContext.
 * Only honors X-Forwarded-For / X-Real-IP when matrix.security.trust-proxy-headers=true.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class ClientIpFilter extends OncePerRequestFilter {

    private final MatrixProperties props;

    public ClientIpFilter(MatrixProperties props) {
        this.props = props;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        try {
            ClientIpContext.set(resolveClientIp(request));
            filterChain.doFilter(request, response);
        } finally {
            ClientIpContext.clear();
        }
    }

    private String resolveClientIp(HttpServletRequest request) {
        if (props.security().trustProxyHeaders()) {
            String xff = request.getHeader("X-Forwarded-For");
            if (xff != null && !xff.isBlank()) {
                int comma = xff.indexOf(',');
                String first = (comma > 0 ? xff.substring(0, comma) : xff).trim();
                if (!first.isBlank()) {
                    return truncate(first);
                }
            }
            String realIp = request.getHeader("X-Real-IP");
            if (realIp != null && !realIp.isBlank()) {
                return truncate(realIp.trim());
            }
        }
        String remote = request.getRemoteAddr();
        return (remote == null || remote.isBlank()) ? "unknown" : truncate(remote.trim());
    }

    private String truncate(String ip) {
        return ip.length() > 64 ? ip.substring(0, 64) : ip;
    }
}
