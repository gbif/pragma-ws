package org.gbif.pragma.script;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ClassPathResource;

/**
 * The selection rules in dna-identification.js, one rule per test on the smallest data that
 * shows it.
 *
 * <p>{@link DnaIdentificationExampleTest} checks the shipped cases end to end on real data;
 * this checks the rules themselves, so a rule can be changed deliberately but not broken by
 * accident. A port of the node suite in the seq-taxonomy repo, run here through the actual
 * GraalJS sandbox rather than a node:vm approximation of it.
 *
 * <p>Add a test for every new rule before implementing it.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SelectionRulesTest {

  @Autowired TestRestTemplate http;
  @Autowired ObjectMapper mapper;

  private String script() throws IOException {
    try (InputStream in =
        new ClassPathResource("static/examples/dna-identification.js").getInputStream()) {
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
  }

  /** The context the examples ship with, carrying the real windows and floors. */
  private JsonNode exampleContext() throws IOException {
    try (InputStream in =
        new ClassPathResource("static/examples/dna/context.json").getInputStream()) {
      return mapper.readTree(in);
    }
  }

  private JsonNode json(String raw) throws IOException {
    return mapper.readTree(raw);
  }

  /** Run the script and return its result, failing the test if it did not run. */
  private JsonNode run(JsonNode occurrence, JsonNode context, ArrayNode hits) throws IOException {
    ScriptResponse res =
        http.postForObject(
            "/api/scripts/execute",
            new ScriptRequest(script(), occurrence, context, hits, 2000L),
            ScriptResponse.class);
    assertThat(res.success()).as("script failed: %s", res.error()).isTrue();
    return res.result();
  }

  // ── builders ───────────────────────────────────────────────────────────────

  private ObjectNode sequence(String id, String gene) {
    ObjectNode s = mapper.createObjectNode();
    s.put("nucleotideSequenceID", id);
    s.put("targetGene", gene);
    s.put("invalid", false);
    return s;
  }

  private ObjectNode occurrenceWith(ObjectNode... sequences) {
    ObjectNode o = mapper.createObjectNode();
    o.put("gbifID", "1");
    ArrayNode arr = o.putArray("nucleotideSequence");
    for (ObjectNode s : sequences) arr.add(s);
    return o;
  }

  /** An occurrence with one COI sequence, the usual subject of a one-rule test. */
  private ObjectNode oneSequence() {
    return occurrenceWith(sequence("seq1", "COI"));
  }

  private ArrayNode hits(Hit... rows) {
    ArrayNode arr = mapper.createArrayNode();
    for (Hit h : rows) arr.add(h.node());
    return arr;
  }

  private Hit hit() {
    return new Hit();
  }

  /** A synthetic row in the shape of the Iceberg hits table. */
  private final class Hit {
    private final ObjectNode n = mapper.createObjectNode();

    private Hit() {
      n.put("nucleotideSequenceID", "seq1");
      n.put("hitRank", 1);
      n.put("identity", 100.0);
      n.put("alnLen", 500);
      n.put("mismatches", 0);
      n.put("gapOpens", 0);
      n.put("qcov", 100.0);
      n.put("dataset", "test_db");
      n.put("targetGene", "coi");
      for (String rank : new String[] {"domain", "kingdom", "phylum", "class", "order",
                                       "family", "genus", "species"}) {
        n.putNull(rank);
      }
    }

    Hit seq(String id) { n.put("nucleotideSequenceID", id); return this; }
    Hit rank(int v) { n.put("hitRank", v); return this; }
    Hit identity(double v) { n.put("identity", v); return this; }
    Hit qcov(double v) { n.put("qcov", v); return this; }
    Hit mismatches(int v) { n.put("mismatches", v); return this; }
    Hit gapOpens(int v) { n.put("gapOpens", v); return this; }
    Hit gene(String v) { n.put("targetGene", v); return this; }
    Hit dataset(String v) { n.put("dataset", v); return this; }
    Hit kingdom(String v) { n.put("kingdom", v); return this; }
    Hit family(String v) { n.put("family", v); return this; }
    Hit genus(String v) { n.put("genus", v); return this; }
    Hit species(String v) { n.put("species", v); return this; }

    /** scientificName and taxonRank are derived, so the setters cannot disagree. */
    ObjectNode node() {
      String species = n.hasNonNull("species") ? n.get("species").asText() : null;
      String genus = n.hasNonNull("genus") ? n.get("genus").asText() : null;
      n.put("scientificName", species != null ? species : genus);
      n.put("taxonRank", species != null ? "species" : "genus");
      n.put("target", "REF|ACC|" + n.get("scientificName").asText());
      return n;
    }
  }

  // ── Gene priority ──────────────────────────────────────────────────────────

  private static final String PRIORITY_ONLY =
      "{\"sequence\":{\"multiSequence\":{\"rule\":\"priority\",\"genePriority\":"
          + "{\"byKingdom\":{\"Animalia\":[\"COI\",\"SSU_rRNA_12S_mitochondrial\"]}}}}}";

  private ObjectNode twoGenes() {
    return occurrenceWith(
        sequence("coi", "COI"), sequence("s12", "SSU_rRNA_12S_mitochondrial"));
  }

  @Test
  void theHigherPriorityGeneWinsEvenWhenTheOtherHasHigherIdentity() throws IOException {
    ArrayNode h = hits(
        hit().seq("coi").identity(95).gene("coi").kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().seq("s12").identity(99.9).gene("ssu_rrna_12s_mitochondrial")
            .kingdom("Animalia").genus("Aus").species("Aus cus"));
    JsonNode out = run(twoGenes(), json(PRIORITY_ONLY), h);

    assertThat(out.at("/diagnostics/selectedTargetGene").asText()).isEqualTo("COI");
    assertThat(out.at("/classification/species").asText()).isEqualTo("Aus bus");
  }

  @Test
  void geneNamesAreMatchedCaseInsensitively() throws IOException {
    // The occurrence carries the vocabulary concept (COI); reference headers are
    // lowercased (coi). Nothing may depend on the two agreeing in case.
    ArrayNode h = hits(
        hit().seq("coi").identity(95).gene("coi").kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().seq("s12").identity(99.9).gene("ssu_rrna_12s_mitochondrial")
            .kingdom("Animalia").genus("Aus").species("Aus cus"));
    JsonNode context = json(
        "{\"sequence\":{\"multiSequence\":{\"rule\":\"priority\",\"genePriority\":"
            + "{\"byKingdom\":{\"Animalia\":[\"coi\",\"ssu_rrna_12s_mitochondrial\"]}}}}}");

    assertThat(run(twoGenes(), context, h).at("/diagnostics/selectedTargetGene").asText())
        .isEqualTo("COI");
  }

  @Test
  void aGeneThePriorityListDoesNotMentionSortsLast() throws IOException {
    ObjectNode occ = occurrenceWith(sequence("h3", "H3"), sequence("coi", "COI"));
    ArrayNode h = hits(
        hit().seq("h3").identity(100).gene("h3").kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().seq("coi").identity(91).gene("coi").kingdom("Animalia").genus("Aus").species("Aus bus"));

    assertThat(run(occ, json(PRIORITY_ONLY), h).at("/diagnostics/selectedTargetGene").asText())
        .isEqualTo("COI");
  }

  @Test
  void twoGenesAgreeingOnASpeciesAreLeftAtSpecies() throws IOException {
    ArrayNode h = hits(
        hit().seq("coi").identity(99).gene("coi").kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().seq("s12").identity(99).gene("ssu_rrna_12s_mitochondrial")
            .kingdom("Animalia").genus("Aus").species("Aus bus"));
    JsonNode out = run(twoGenes(), exampleContext(), h);

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("species");
    assertThat(out.at("/classification/species").asText()).isEqualTo("Aus bus");
    assertThat(out.at("/diagnostics/demotedTo").isNull()).isTrue();
  }

  // ── The tie window, per sequence ───────────────────────────────────────────

  @Test
  void aRivalOneMismatchFurtherFromTheQueryDoesNotJoinTheTie() throws IOException {
    ArrayNode h = hits(
        hit().rank(1).identity(99.5).mismatches(1).kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().rank(2).identity(99.0).mismatches(2).kingdom("Animalia").genus("Aus").species("Aus cus"));
    JsonNode out = run(oneSequence(), exampleContext(), h);

    // One discriminating position is evidence, so the species call stands.
    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("species");
    assertThat(out.at("/classification/species").asText()).isEqualTo("Aus bus");
  }

  @Test
  void anEqualMismatchRivalOfAnotherSpeciesDemotesToGenus() throws IOException {
    ArrayNode h = hits(
        hit().rank(1).identity(99.5).mismatches(1).kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().rank(2).identity(99.5).mismatches(1).kingdom("Animalia").genus("Aus").species("Aus cus"));
    JsonNode out = run(oneSequence(), exampleContext(), h);

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("genus");
    assertThat(out.at("/classification/scientificName").asText()).isEqualTo("Aus");
    assertThat(out.at("/diagnostics/perSequence/0/tiedReferenceCount").asInt()).isEqualTo(2);
  }

  @Test
  void theTieWindowsAreReadFromContextNotBakedIn() throws IOException {
    ArrayNode h = hits(
        hit().rank(1).identity(99.5).mismatches(1).kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().rank(2).identity(99.0).mismatches(2).kingdom("Animalia").genus("Aus").species("Aus cus"));
    // Widening the mismatch window to 1 reproduces the pre-2026-12 behaviour.
    JsonNode out = run(oneSequence(), json("{\"sequence\":{\"tieMismatchWindow\":1}}"), h);

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("genus");
  }

  // ── Identity floors per rank ───────────────────────────────────────────────

  /** A context carrying nothing but the given per-gene floors. */
  private JsonNode floors(String byGeneJson) throws IOException {
    return json("{\"sequence\":{\"rankFloors\":{\"default\":{},\"byGene\":" + byGeneJson + "}}}");
  }

  private static final String COI_SPECIES_97 = "{\"COI\":{\"default\":{\"species\":97}}}";

  @Test
  void aMatchBelowTheSpeciesFloorForItsGeneIsCappedAtGenus() throws IOException {
    ArrayNode h = hits(hit().identity(96).gene("coi")
        .kingdom("Animalia").family("Fidae").genus("Aus").species("Aus bus"));
    JsonNode out = run(oneSequence(), floors(COI_SPECIES_97), h);

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("genus");
    assertThat(out.at("/classification/scientificName").asText()).isEqualTo("Aus");
    assertThat(out.get("classification").has("species")).isFalse();
  }

  @Test
  void aMatchThatClearsTheFloorKeepsItsSpeciesCall() throws IOException {
    ArrayNode h = hits(hit().identity(97).gene("coi")
        .kingdom("Animalia").genus("Aus").species("Aus bus"));
    JsonNode out = run(oneSequence(), floors(COI_SPECIES_97), h);

    // The floor is inclusive: exactly at it is good enough.
    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("species");
    assertThat(out.at("/classification/scientificName").asText()).isEqualTo("Aus bus");
  }

  @Test
  void floorsArePerGeneSoTheSameIdentityCapsOneMarkerAndNotAnother() throws IOException {
    JsonNode context = floors(
        "{\"COI\":{\"default\":{\"species\":97}},"
            + "\"SSU_rRNA_18S_eukaryotic\":{\"default\":{\"species\":99.5}}}");

    assertThat(rankAt("COI", context)).isEqualTo("species");
    assertThat(rankAt("SSU_rRNA_18S_eukaryotic", context)).isEqualTo("genus");
  }

  private String rankAt(String gene, JsonNode context) throws IOException {
    ArrayNode h = hits(hit().identity(98).gene(gene)
        .kingdom("Animalia").genus("Aus").species("Aus bus"));
    return run(occurrenceWith(sequence("seq1", gene)), context, h)
        .at("/classification/taxonRank").asText();
  }

  @Test
  void aTaxonGroupOverridesTheGeneWideFloor() throws IOException {
    JsonNode context = floors(
        "{\"COI\":{\"default\":{\"species\":97},\"byKingdom\":{\"Plantae\":{\"species\":99.5}}}}");

    assertThat(rankForKingdom("Animalia", context)).isEqualTo("species");
    assertThat(rankForKingdom("Plantae", context)).isEqualTo("genus");
  }

  private String rankForKingdom(String kingdom, JsonNode context) throws IOException {
    ArrayNode h = hits(hit().identity(98).gene("coi")
        .kingdom(kingdom).genus("Aus").species("Aus bus"));
    return run(oneSequence(), context, h).at("/classification/taxonRank").asText();
  }

  @Test
  void aGeneWithNoFloorConfiguredIsNeverCapped() throws IOException {
    ArrayNode h = hits(hit().identity(70).gene("coi")
        .kingdom("Animalia").genus("Aus").species("Aus bus"));
    JsonNode out = run(oneSequence(), floors("{}"), h);

    // Adding floors must not change the answer for a marker nobody has set one
    // for -- otherwise the default would silently be "cap everything".
    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("species");
  }

  @Test
  void aFloorOnlyEverCapsItNeverPromotesACall() throws IOException {
    ArrayNode h = hits(hit().identity(100).gene("coi")
        .kingdom("Animalia").family("Fidae").genus("Aus"));
    JsonNode out = run(oneSequence(), floors(COI_SPECIES_97), h);

    // The reference is identified to genus; clearing a species floor cannot
    // invent a species for it.
    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("genus");
  }

  @Test
  void theFloorAndTheTieRuleBothApplyAndTheShallowerOneWins() throws IOException {
    ArrayNode h = hits(
        hit().rank(1).identity(96).mismatches(4).gene("coi")
            .kingdom("Animalia").family("Fidae").genus("Aus").species("Aus bus"),
        hit().rank(2).identity(96).mismatches(4).gene("coi")
            .kingdom("Animalia").family("Fidae").genus("Bus").species("Bus cus"));
    // The tie spans two genera, so the tie rule demotes to family. The species
    // floor would only have reached genus; the deeper cut must hold.
    JsonNode out = run(oneSequence(), floors(COI_SPECIES_97), h);

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("family");
    assertThat(out.at("/classification/scientificName").asText()).isEqualTo("Fidae");
  }

  // ── Attribution ────────────────────────────────────────────────────────────

  @Test
  void aDatasetTheContextDoesNotKnowStillReportsItsRawName() throws IOException {
    ArrayNode h = hits(hit().dataset("some_new_db")
        .kingdom("Animalia").genus("Aus").species("Aus bus"));
    JsonNode attribution = run(oneSequence(), exampleContext(), h).at("/classification/attribution");

    // A context that has gone stale against a rebuilt index loses detail, not
    // the attribution itself.
    assertThat(attribution).hasSize(1);
    assertThat(attribution.get(0).get("dataset").asText()).isEqualTo("some_new_db");
    assertThat(attribution.get(0).size()).isEqualTo(1);
  }

  @Test
  void aTieSpanningTwoDatabasesCreditsBoth() throws IOException {
    ArrayNode h = hits(
        hit().rank(1).identity(99.5).mismatches(1).dataset("midori2_12s")
            .kingdom("Animalia").genus("Aus").species("Aus bus"),
        hit().rank(2).identity(99.5).mismatches(1).dataset("mitofish_12s")
            .kingdom("Animalia").genus("Aus").species("Aus cus"));
    JsonNode out = run(oneSequence(), exampleContext(), h);
    JsonNode attribution = out.at("/classification/attribution");

    assertThat(out.at("/classification/taxonRank").asText()).isEqualTo("genus");
    assertThat(attribution).hasSize(2);
    assertThat(attribution.get(0).get("shortName").asText()).isEqualTo("midori2");
    assertThat(attribution.get(1).get("shortName").asText()).isEqualTo("mitofish");
  }

  // ── Nothing to identify ────────────────────────────────────────────────────

  @Test
  void anOccurrenceWithNoSequencesYieldsNoClassification() throws IOException {
    JsonNode out = run(occurrenceWith(), exampleContext(), mapper.createArrayNode());

    assertThat(out.get("classification").isNull()).isTrue();
    assertThat(out.at("/diagnostics/reason").asText()).isEqualTo("NO_USABLE_SEQUENCES");
  }

  @Test
  void sequencesThatWereSearchedAndAllMissedYieldNoClassification() throws IOException {
    ArrayNode h = mapper.createArrayNode();
    ObjectNode miss = h.addObject();
    miss.put("nucleotideSequenceID", "seq1");
    miss.putNull("hitRank");
    miss.putNull("target");
    JsonNode out = run(oneSequence(), exampleContext(), h);

    // A miss is a final answer, and must be distinguishable from a crash.
    assertThat(out.get("classification").isNull()).isTrue();
    assertThat(out.at("/diagnostics/reason").asText()).isEqualTo("NO_MATCHES");
  }

  @Test
  void aSequenceFlaggedInvalidIsExcludedBeforeItsHitsAreRead() throws IOException {
    ObjectNode bad = sequence("bad", "COI");
    bad.put("invalid", true);
    ArrayNode h = hits(hit().seq("bad").kingdom("Animalia").genus("Aus").species("Aus bus"));
    JsonNode out = run(occurrenceWith(bad), exampleContext(), h);

    assertThat(out.get("classification").isNull()).isTrue();
    assertThat(out.at("/diagnostics/reason").asText()).isEqualTo("NO_USABLE_SEQUENCES");
  }

  // ── Runner compatibility ───────────────────────────────────────────────────

  @Test
  void theScriptStaysLoadableByTheRunner() throws IOException {
    String src = script();

    // The runner evaluates a bare script, so a module keyword would break it at
    // load time rather than in any one rule.
    assertThat(src).doesNotContain("import ").doesNotContain("export ");
    assertThat(src).contains("function run(occurrence, context, hits)");
  }
}
