package com.enterprise.matrix.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.tomcat.servlet.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.List;

@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final AuthInterceptor authInterceptor;
    private final String[] allowedOriginPatterns;

    public WebConfig(
            AuthInterceptor authInterceptor,
            @Value("${matrix.cors.allowed-origins:*}") List<String> allowedOrigins
    ) {
        this.authInterceptor = authInterceptor;
        this.allowedOriginPatterns = (allowedOrigins == null || allowedOrigins.isEmpty())
                ? new String[]{"*"}
                : allowedOrigins.toArray(String[]::new);
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        // Matrix C-S endpoints must be reachable by arbitrary web clients (Element Web / Cinny).
        // Auth uses Bearer tokens, not cookies, so wildcard origins are spec-compliant without credentials.
        // Scope CORS strictly to protocol paths; never expose /actuator or admin endpoints cross-origin.
        for (String path : new String[]{"/_matrix/**", "/.well-known/**"}) {
            registry.addMapping(path)
                    .allowedOriginPatterns(allowedOriginPatterns)
                    .allowedMethods("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
                    .allowedHeaders("Authorization", "Content-Type", "Accept", "X-Requested-With")
                    .exposedHeaders("Content-Disposition", "Content-Type", "Retry-After")
                    .allowCredentials(false)
                    .maxAge(3600);
        }
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(authInterceptor)
                .addPathPatterns("/_matrix/**")
                .excludePathPatterns(
                        "/_matrix/client/versions",
                        "/_matrix/client/v3/login",
                        "/_matrix/client/r0/login",
                        "/_matrix/client/v3/register",
                        "/_matrix/client/r0/register",
                        "/_matrix/client/v3/register/available",
                        "/_matrix/client/r0/register/available",
                        "/_matrix/admin/v1/bootstrap/status",
                        "/_matrix/admin/v1/bootstrap"
                );
    }

    @Override
    public void addViewControllers(ViewControllerRegistry registry) {
        // Standalone Enterprise Admin Console SPA routes (static shell is public; all data APIs require ADMIN Bearer token)
        registry.addViewController("/admin").setViewName("forward:/admin.html");
        registry.addViewController("/admin/").setViewName("forward:/admin.html");
        registry.addViewController("/admin/setup").setViewName("forward:/admin.html");
        registry.addViewController("/admin/login").setViewName("forward:/admin.html");
        registry.addViewController("/admin/overview").setViewName("forward:/admin.html");
        registry.addViewController("/admin/users").setViewName("forward:/admin.html");
        registry.addViewController("/admin/audit-logs").setViewName("forward:/admin.html");
        registry.addViewController("/admin/rooms").setViewName("forward:/admin.html");
    }

    /**
     * Matrix Megolm session IDs (and some event/key IDs) are Base64 strings that can contain '/'.
     * Clients URL-encode '/' as '%2F' in path segments (e.g. /room_keys/keys/{roomId}/{sessionId}).
     * Configure Tomcat to pass '%2F' through so Spring MVC decodes @PathVariable cleanly instead of returning 400.
     */
    @Bean
    public WebServerFactoryCustomizer<TomcatServletWebServerFactory> tomcatEncodedSlashCustomizer() {
        return factory -> factory.addConnectorCustomizers(
                connector -> connector.setEncodedSolidusHandling("passthrough")
        );
    }
}
