package com.enterprise.matrix;

import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
@EnableConfigurationProperties(MatrixProperties.class)
public class MatrixServerApplication {
    public static void main(String[] args) {
        SpringApplication.run(MatrixServerApplication.class, args);
    }
}
