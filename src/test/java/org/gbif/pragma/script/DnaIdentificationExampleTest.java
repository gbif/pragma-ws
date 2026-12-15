package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ClassPathResource;

/**
 * What the dna-identification.js cases are expected to decide.
 *
 * <p>{@link ExamplesManifestTest} only checks that every case runs; this checks that each one
 * still reaches the answer its label claims. All four fixtures are real GBIF occurrences searched
 * against the real reference index, so these are also a regression test on the selection rule
 * itself.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class DnaIdentificationExampleTest {

  private static final String EXAMPLES = "static/examples/";

  @Autowired TestRestTemplate http;
  @Autowired ObjectMapper mapper;

  private static String source(String path) throws IOException {
    try (InputStream in = new ClassPathResource(EXAMPLES + path).getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  /** Runs dna-identification.js over one named case's fixtures. */
  private JsonNode resolve(String name) throws IOException {
    ScriptRequest request =
        new ScriptRequest(
            source("dna-identification.js"),
            mapper.readTree(source("dna/" + name + ".occurrence.json")),
            mapper.readTree(source("dna/context.json")),
            mapper.readTree(source("dna/" + name + ".hits.json")),
            2000L);
    ScriptResponse res = http.postForObject("/api/scripts/execute", request, ScriptResponse.class);
    assertThat(res.success()).as("%s failed: %s", name, res.error()).isTrue();
    return res.result();
  }

  @Test
  void neitherGeneReachesSpeciesAndBothAgreeOnTheGenus() throws IOException {
    JsonNode out = resolve("multigene");
    JsonNode c = out.get("classification");

    assertThat(c.get("taxonRank").asText()).isEqualTo("genus");
    assertThat(c.get("scientificName").asText()).isEqualTo("Camponotus");
    assertThat(c.has("species")).isFalse(); // ranks below the cap are cleared

    // COI's best hit is C. repens at 96.8% and 12S's is C. grandidieri at 93.1%.
    // Each is capped at the rank its identity supports, and both then say
    // Camponotus -- so they agree, and nothing was demoted for disagreeing.
    assertThat(out.at("/diagnostics/demotedTo").isNull()).isTrue();
    assertThat(c.get("remarks").asText()).contains("agreed at genus Camponotus");
    assertThat(c.get("remarks").asText()).doesNotContain("disagreed");
    assertThat(out.at("/diagnostics/perSequence/0/cappedFrom/name").asText())
        .isEqualTo("Camponotus repens");
    assertThat(out.at("/diagnostics/perSequence/0/cappedFrom/floor").asInt()).isEqualTo(97);
    assertThat(out.at("/diagnostics/selectedTargetGene").asText()).isEqualTo("COI");

    // The regression the consensus walk is easy to get wrong: BOLD states no domain and
    // MIDORI no kingdom, phylum, class or order, and empty ranks must not read as
    // disagreement and collapse the answer to domain.
    assertThat(c.get("kingdom").asText()).isEqualTo("Animalia");
    assertThat(c.get("family").asText()).isEqualTo("Formicidae");
  }

  @Test
  void aSingleGeneBelowItsFloorIsCappedAtGenus() throws IOException {
    JsonNode c = resolve("single-gene").get("classification");

    // Nothing contradicts it and nothing ties; 96.8% is simply under the 97%
    // floor for COI.
    assertThat(c.get("taxonRank").asText()).isEqualTo("genus");
    assertThat(c.get("scientificName").asText()).isEqualTo("Camponotus");
  }

  @Test
  void aCleanMatchStillReachesSpecies() throws IOException {
    JsonNode out = resolve("clean-species");
    JsonNode c = out.get("classification");

    // 100% over the whole query, one species, no tie: the floors must not stop
    // a call the evidence does support.
    assertThat(c.get("taxonRank").asText()).isEqualTo("species");
    assertThat(c.get("scientificName").asText()).isEqualTo("Clupea harengus");
    assertThat(c.at("/basedOn/0/hit/identity").asDouble()).isEqualTo(100.0);
    assertThat(out.at("/diagnostics/perSequence/0/cappedFrom").isNull()).isTrue();
  }

  @Test
  void aGeneWithNoReferenceCoverageIsUnclassifiedRatherThanWrong() throws IOException {
    JsonNode out = resolve("no-reference-coverage");

    assertThat(out.get("classification").isNull()).isTrue();
    assertThat(out.at("/diagnostics/reason").asText()).isEqualTo("NO_MATCHES");
    // Searched and found nothing is not the same as never searched.
    assertThat(out.at("/diagnostics/sequencesConsidered").asInt()).isEqualTo(1);
  }

  @Test
  void twoSpeciesTiedOnOneSequenceDemoteToTheirGenus() throws IOException {
    JsonNode out = resolve("species-tie");
    JsonNode c = out.get("classification");

    // Clupea harengus and C. pallasii both at 98.5% with two differences each.
    // 98.5% clears the 98% floor for this marker, so this is a tie rather than
    // a cap -- the two reasons for landing above species stay distinguishable.
    assertThat(out.at("/diagnostics/perSequence/0/cappedFrom").isNull()).isTrue();
    assertThat(c.get("taxonRank").asText()).isEqualTo("genus");
    assertThat(c.get("scientificName").asText()).isEqualTo("Clupea");
    assertThat(out.at("/diagnostics/perSequence/0/tiedReferenceCount").asInt()).isEqualTo(2);

    // The tie width is a lower bound: vsearch truncated the hits at --maxhits 100.
    assertThat(out.at("/diagnostics/perSequence/0/hitCount").asInt()).isEqualTo(100);
  }

  @Test
  void theClassificationCarriesItsEvidenceAndItsSource() throws IOException {
    JsonNode c = resolve("multigene").get("classification");

    // basedOn is always a list. Here the genus call rests on both genes, so
    // both sources are credited; a single field would have named only BOLD.
    assertThat(c.get("basedOn")).hasSize(2);
    assertThat(c.at("/basedOn/0/dataset").asText()).isEqualTo("boldistilled_coi");
    assertThat(c.at("/basedOn/1/dataset").asText()).isEqualTo("midori2_12s");

    // Keyed on the hit's dataset column, which is not the source's short_name
    // in datasets.yaml -- 7 of the 26 sources differ.
    assertThat(c.at("/basedOn/0/shortName").asText()).isEqualTo("boldistilled");
    assertThat(c.at("/basedOn/0/citation").asText()).contains("BOLD");

    // The evidence itself, per source -- there is no identity at the root of
    // the classification, because this call rests on two hits and one number
    // there could only ever have described one of them.
    assertThat(c.has("identity")).isFalse();
    assertThat(c.has("qcovs")).isFalse();
    assertThat(c.at("/basedOn/0/hit/identity").asDouble()).isEqualTo(96.8);
    assertThat(c.at("/basedOn/0/hit/qcov").asDouble()).isEqualTo(100.0);
    assertThat(c.at("/basedOn/0/hit/accessionNumber").asText()).isNotEmpty();
  }

  @Test
  void referenceHeadersKeepUnderscoresInDatasetNames() throws IOException {
    JsonNode out = resolve("multigene");

    // dataset and targetGene are identifiers, so the underscore-to-space conversion that
    // the other header fields need must not be applied to them.
    assertThat(out.at("/diagnostics/perSequence/0/dataset").asText()).isEqualTo("boldistilled_coi");
    assertThat(out.at("/diagnostics/perSequence/1/dataset").asText()).isEqualTo("midori2_12s");
  }
}
