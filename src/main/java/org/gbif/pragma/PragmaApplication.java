package org.gbif.pragma;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;

@SpringBootApplication
@ConfigurationPropertiesScan
public class PragmaApplication {

  public static void main(String[] args) {
    SpringApplication.run(PragmaApplication.class, args);
  }
}
