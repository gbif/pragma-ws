package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

/**
 * That every reference source the shipped hits name can actually be attributed.
 *
 * <p>A hit carries a {@code dataset} field -- {@code midori2_12s}, {@code boldistilled_coi} --
 * written into the reference FASTA header by that source's converter. The script does not
 * interpret it: it looks the value up in {@code context.referenceDatasets} to enrich the
 * identification with that source's version, taxonomic scope and citation. That lookup is the
 * whole of attribution.
 *
 * <p>The failure this guards is quiet. A {@code dataset} with no entry does not error; the
 * attribution degrades to a bare name with no citation, no version and no scope. So nothing
 * would otherwise notice that {@code context/datasets.yaml} has fallen behind the UDB the hits
 * were searched against -- which is exactly what happens when a source is added upstream or a
 * version is bumped and the copy is not re-copied.
 *
 * <p>This does not re-derive the context, which {@code context/build_context.py --check} does and
 * which needs Python. It asserts the property that matters without needing either.
 */
class ContextAttributionTest {

  private static final String EXAMPLES = "static/examples/";
  private static final ObjectMapper MAPPER = new ObjectMapper();

  /** Every *.hits.json the examples ship. Named here so a new fixture is a deliberate addition. */
  private static final List<String> HITS =
      List.of(
          "multigene.hits.json",
          "clean-species.hits.json",
          "species-tie.hits.json",
          "single-gene.hits.json",
          "no-reference-coverage.hits.json");

  private static JsonNode json(String path) throws IOException {
    try (InputStream in = new ClassPathResource(EXAMPLES + path).getInputStream()) {
      return MAPPER.readTree(new String(in.readAllBytes(), StandardCharsets.UTF_8));
    }
  }

  private static Set<String> datasetsNamedByHits() throws IOException {
    Set<String> named = new LinkedHashSet<>();
    for (String file : HITS) {
      for (JsonNode hit : json("dna/" + file)) {
        JsonNode dataset = hit.get("dataset");
        // A null target is a searched-but-no-match row; it names no source.
        if (dataset != null && !dataset.isNull()) {
          named.add(dataset.asText());
        }
      }
    }
    return named;
  }

  @Test
  void everyDatasetNamedByAHitCanBeAttributed() throws IOException {
    JsonNode sources = json("dna/context.json").get("referenceDatasets");
    Set<String> named = datasetsNamedByHits();
    assertThat(named).as("the hits fixtures name no reference source at all").isNotEmpty();

    List<String> unattributable = new ArrayList<>();
    for (String dataset : named) {
      if (sources.get(dataset) == null) {
        unattributable.add(dataset);
      }
    }
    assertThat(unattributable)
        .as(
            "reference sources named by a hit but absent from context.referenceDatasets -- "
                + "identifications from them lose their citation, version and scope. "
                + "Re-copy context/datasets.yaml from gbif/sequence-annotation-db-build so it "
                + "matches the UDB these hits were searched against, then rerun "
                + "context/build_context.py")
        .isEmpty();
  }

  @Test
  void anAttributionCarriesEnoughToCiteTheSource() throws IOException {
    JsonNode sources = json("dna/context.json").get("referenceDatasets");
    for (String dataset : datasetsNamedByHits()) {
      JsonNode source = sources.get(dataset);
      // A missing source is everyDatasetNamedByAHitCanBeAttributed's finding, not this one's;
      // failing here too would report one fault as two, the second with no useful message.
      if (source == null) {
        continue;
      }
      assertThat(source.path("shortName").asText()).as("shortName of %s", dataset).isNotEmpty();
      assertThat(source.path("version").asText()).as("version of %s", dataset).isNotEmpty();
      assertThat(source.path("targetGene").asText()).as("targetGene of %s", dataset).isNotEmpty();
      assertThat(source.path("citation").asText()).as("citation of %s", dataset).isNotEmpty();
    }
  }

  @Test
  void theMapIsKeyedOnTheHeaderDatasetNameAndNotTheSourceDirectory() throws IOException {
    // short_name names the SOURCE -- the download directory and the CLI selector. dataset_name
    // names the OUTPUT, and so the value that reaches a hit. They differ for 7 of the 26
    // sources, including all three the fixtures name, so keying this map on short_name would
    // lose attribution for every example that ships.
    //
    // Asserted over the map rather than over the fixtures: a future fixture from a source where
    // the two names coincide must not fail this.
    JsonNode sources = json("dna/context.json").get("referenceDatasets");
    List<String> renamed = new ArrayList<>();
    sources
        .properties()
        .forEach(
            entry -> {
              String shortName = entry.getValue().path("shortName").asText();
              if (!shortName.equals(entry.getKey())) {
                renamed.add(entry.getKey());
                // The source name must not also be a key: if it were, a consumer that joined on
                // short_name would appear to work and attribute to the wrong gene's output.
                assertThat(sources.get(shortName))
                    .as("%s is keyed on its output name, but %s is a key too", entry.getKey(),
                        shortName)
                    .isNull();
              }
            });
    assertThat(renamed)
        .as("no source is keyed differently from its short_name -- has the distinction gone?")
        .isNotEmpty();
  }

}
