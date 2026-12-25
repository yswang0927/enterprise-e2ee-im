package com.enterprise.matrix.config;

import com.enterprise.matrix.service.AuthService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.HandlerInterceptor;

@Component
public class AuthInterceptor implements HandlerInterceptor {

    private final AuthService authService;

    public AuthInterceptor(AuthService authService) {
        this.authService = authService;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if ("OPTIONS".equalsIgnoreCase(request.getMethod())) {
            return true;
        }
        String token = extractToken(request);
        if (token == null || token.isBlank()) {
            throw MatrixException.unauthorized("M_MISSING_TOKEN", "Missing access token");
        }
        AuthContext ctx = authService.authenticate(token);
        if (ctx == null) {
            throw MatrixException.unauthorized("M_UNKNOWN_TOKEN", "Invalid or expired access token");
        }
        request.setAttribute(AuthContext.REQUEST_ATTR, ctx);
        return true;
    }

    private String extractToken(HttpServletRequest request) {
        String auth = request.getHeader("Authorization");
        if (auth != null && auth.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return auth.substring(7).trim();
        }
        return request.getParameter("access_token");
    }
}
