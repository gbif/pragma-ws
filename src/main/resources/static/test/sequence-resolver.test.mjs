/**
 * Tests for sequence-resolver.js.
 *
 * The first group runs the real fixture — a Madagascan ant (GBIF 1413807517)
 * whose publisher called it Camponotus repens, carrying three sequences (COI-5P,
 * 12S and H3) searched against the full 5.08M-reference UDB. The rest are the
 * smallest synthetic cases that each pin one rule.
 *
 * Add a test for every new rule before implementing it, and keep each test to one
 * rule with the least data that demonstrates it.
 */
import {
  assert, fixture, hit, occurrenceWith, runScript, SCRIPT_SOURCE, test,
} from './harness.mjs';

const COI_SEQ = 'e01c72165b9512aa2b5b9f864ba49528';
const S12_SEQ = 'ab4121138e6e542379b2768bb714060d';
const H3_SEQ = '0e7fe9ed8f9eab5a58d00445a8dde04c';

const real = () => [
  fixture('fixtures/multigene.occurrence.json'),
  fixture('fixtures/context.json'),
  fixture('fixtures/multigene.hits.json'),
];

// ── The real fixture ─────────────────────────────────────────────────────────

test('neither gene reaches species, and both agree the genus is Camponotus',
  "The whole resolver on one real occurrence: a Madagascan ant (GBIF 1413807517) "
  + "carrying COI, 12S and H3 sequences, searched against the full 5.08M-reference "
  + "database. Both genes point at Camponotus, but neither is close enough to any "
  + "reference to name a species, so the call stops at genus. The remarks must say the "
  + "genes agreed rather than disagreed: an earlier version reported a conflict that "
  + "never happened, which made a well-supported genus call read like a failed species "
  + "call.",
  async () => {
  const { result } = await runScript(...real());

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Camponotus');
  assert.equal(result.classification.genus, 'Camponotus');
  assert.equal(result.classification.family, 'Formicidae');
  assert.equal(result.classification.species, undefined);

  // Nothing contradicted anything: COI's 14 hits are 13/14 Camponotus and 12S's
  // 23 are 23/23 Camponotus. The call is above species because neither identity
  // supports one, not because the genes fought. Claiming a demotion here would
  // report a conflict that did not happen.
  assert.equal(result.diagnostics.demotedTo, null);
  assert.match(result.classification.remarks, /agreed at genus Camponotus/);
  assert.doesNotMatch(result.classification.remarks, /disagreed/);
});

test('both genes are capped at the rank their identity supports',
  "Identity floors on real data. The best COI reference is Camponotus repens at 96.8%, "
  + "just under the 97% floor configured for COI; the best 12S reference is Camponotus "
  + "grandidieri at 93.1% against a 98% floor. Each is cut back to genus and records what "
  + "it was cut from, so the reason stays auditable. Note the uncomfortable part this "
  + "test pins deliberately: the species COI proposed is the one the publisher asserted, "
  + "so the floor discards a call that may well be right. That is the cost of the rule, "
  + "made visible rather than hidden.",
  async () => {
  const { result } = await runScript(...real());
  const bySeq = Object.fromEntries(
    result.diagnostics.perSequence.map((p) => [p.nucleotideSequenceID, p]));

  // COI's best hit is Camponotus repens at 96.8%, under the 97% COI floor.
  assert.equal(bySeq[COI_SEQ].scientificName, 'Camponotus');
  assert.equal(bySeq[COI_SEQ].cappedFrom.rank, 'species');
  assert.equal(bySeq[COI_SEQ].cappedFrom.name, 'Camponotus repens');
  assert.equal(bySeq[COI_SEQ].cappedFrom.floor, 97);

  // 12S's is Camponotus grandidieri at 93.1%, far under the 98% 12S floor.
  assert.equal(bySeq[S12_SEQ].scientificName, 'Camponotus');
  assert.equal(bySeq[S12_SEQ].cappedFrom.name, 'Camponotus grandidieri');
  assert.equal(bySeq[S12_SEQ].cappedFrom.floor, 98);

  // Worth keeping in view: the species COI proposed is the one the publisher
  // asserted, so the floor also discards a call that happens to be right here.
  assert.equal(bySeq[COI_SEQ].cappedFrom.name, fixture('fixtures/multigene.occurrence.json').species);
});

test('a sequence that was searched and matched nothing is left out',
  "H3 is a real gene on this occurrence that the reference database does not cover. The "
  + "batch job still emits a row for it with a null target, so that a sequence which was "
  + "searched and missed can be told apart from one that was never searched. The resolver "
  + "has to drop it rather than let a null reference reach the consensus, so the "
  + "diagnostics show two sequences, not three.",
  async () => {
  const { result } = await runScript(...real());
  const ids = result.diagnostics.perSequence.map((p) => p.nucleotideSequenceID);

  // H3 is a real gene on this occurrence that the reference database does not
  // cover, so its row carries a null target rather than being absent.
  assert.ok(!ids.includes(H3_SEQ));
  assert.equal(ids.length, 2);
});

test('COI is chosen over 12S by the Animalia gene priority',
  "When an occurrence carries several markers, something has to decide which one "
  + "speaks. The rule is a per-kingdom priority list taken from the context, not the "
  + "highest identity: for animals COI is the barcode of record and is preferred even "
  + "when another marker scores better. Choosing by identity instead would let whichever "
  + "marker happened to have a closer relative in the database decide the answer.",
  async () => {
  const { result } = await runScript(...real());

  assert.equal(result.diagnostics.taxonGroup, 'Animalia');
  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
  assert.equal(result.diagnostics.selectedSequenceID, COI_SEQ);
});

test('the empty ranks of either reference source do not collapse the consensus',
  "The trap that is easiest to get wrong and that looks like it is working. Reference "
  + "sources fill different ranks: BOLD states no domain, MIDORI states no kingdom, "
  + "phylum, class or order. A consensus walk that treats an absent rank as disagreement "
  + "stops at the first gap and demotes everything to domain Eukaryota. This asserts the "
  + "gaps really are present in the fixture, so the test cannot pass by accident, and "
  + "that the answer is still genus.",
  async () => {
  const [, , hits] = real();
  const coi = hits.find((h) => h.nucleotideSequenceID === COI_SEQ && h.target);
  const s12 = hits.find((h) => h.nucleotideSequenceID === S12_SEQ && h.target);

  // The two sources have complementary gaps: BOLD states no domain, MIDORI
  // states no kingdom, phylum, class or order. A consensus walk that treated an
  // absent rank as disagreement would stop at the first of those and demote to
  // domain — this is the regression test for that.
  assert.equal(coi.domain, null);
  assert.equal(coi.kingdom, 'Animalia');
  assert.equal(s12.domain, 'Eukaryota');
  assert.equal(s12.kingdom, null);

  const { result } = await runScript(...real());
  assert.equal(result.classification.taxonRank, 'genus');
});

test('every rank the selected reference states reaches the output, domain included',
  "The output used to skip `domain` while cfg.rankOrder included it, so the rank was "
  + "read for the consensus walk and the floors and then dropped on the way out. The "
  + "reference here states all eight, and all eight must come through: the output field "
  + "list is cfg.rankOrder, not a literal, so a rank added to the reference header needs "
  + "no second edit here.",
  async () => {
  const occ = occurrenceWith([{ nucleotideSequenceID: 's1', sequence: 'ACGT', targetGene: 'COI' }]);
  const hits = [hit({
    sequenceID: 's1', identity: 100, domain: 'Eukaryota', kingdom: 'Animalia',
    phylum: 'Chordata', clazz: 'Actinopteri', order: 'Clupeiformes',
    family: 'Clupeidae', genus: 'Clupea', species: 'Clupea harengus',
  })];
  const { result } = await runScript(occ, fixture('fixtures/context.json'), hits);
  assert.deepEqual(
    ['domain', 'kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'species']
      .filter((r) => r in result.classification),
    ['domain', 'kingdom', 'phylum', 'class', 'order', 'family', 'genus', 'species']
  );
  assert.equal(result.classification.domain, 'Eukaryota');
});

test('a classification always carries the rank it asserts',
  "What the missing domain actually broke, and the reason to guard it rather than just "
  + "the field. Two sequences whose best hits sit in different kingdoms -- a fungus and "
  + "an animal, the ordinary multi-marker eDNA case -- demote to their common domain, so "
  + "taxonRank becomes 'domain'. While the output dropped that field the object named a "
  + "rank it then refused to carry, and classification[classification.taxonRank] was "
  + "undefined for any consumer reading it generically.",
  async () => {
  const occ = occurrenceWith([
    { nucleotideSequenceID: 's1', sequence: 'ACGT', targetGene: 'COI' },
    { nucleotideSequenceID: 's2', sequence: 'ACGT', targetGene: 'COI' },
  ]);
  const hits = [
    hit({ sequenceID: 's1', domain: 'Eukaryota', kingdom: 'Fungi', phylum: 'Basidiomycota',
      family: 'F1', genus: 'G1', species: 'G1 s1' }),
    hit({ sequenceID: 's2', domain: 'Eukaryota', kingdom: 'Animalia', phylum: 'Chordata',
      family: 'F2', genus: 'G2', species: 'G2 s2' }),
  ];
  const { result } = await runScript(occ, fixture('fixtures/context.json'), hits);
  const cls = result.classification;
  assert.equal(cls.taxonRank, 'domain');
  assert.equal(cls.scientificName, 'Eukaryota');
  assert.equal(cls[cls.taxonRank], 'Eukaryota');
});

test('a rank the reference does not state is still absent, not empty',
  "The other half of letting every stated rank through: it must not invent the ones the "
  + "source left out. BOLD states kingdom down to species and no domain, and the real "
  + "fixture's winning hit is a BOLD one -- so `domain` is legitimately missing there, "
  + "and must be missing as an absent key rather than as an empty string, which "
  + "`rank in cls` would report as a stated rank.",
  async () => {
  const { result } = await runScript(...real());
  assert.equal('domain' in result.classification, false);
  assert.equal(result.classification.kingdom, 'Animalia');
});

test('the occurrence is left carrying the classification',
  "The runner contract. Of the three arguments only the occurrence is mutable; context "
  + "and hits arrive deep-frozen. A caller can therefore read the answer either from the "
  + "return value or from the occurrence it passed in, and this pins that the two agree.",
  async () => {
  const { result, occurrence } = await runScript(...real());
  assert.deepEqual(occurrence.dnaClassification, result.classification);
});

test('dataset and target gene keep their underscores',
  "A parsing trap inherited from the node proxy, whose header parser replaces "
  + "underscores with spaces across every field of the 23-field reference header. That is "
  + "right for taxon names, which really do contain spaces, and wrong for identifiers: it "
  + "turns midori2_12s into midori2 12s and breaks the join to the reference-source "
  + "metadata that basedOn depends on.",
  async () => {
  const [, , hits] = real();
  const s12 = hits.find((h) => h.nucleotideSequenceID === S12_SEQ && h.target);

  // node-server/index.mjs parseTargetHeader replaces _ with a space in every
  // field, which turns these identifiers into "midori2 12s" and
  // "ssu rrna 12s mitochondrial". Only fields that held whitespace convert.
  assert.equal(s12.dataset, 'midori2_12s');
  assert.equal(s12.targetGene, 'ssu_rrna_12s_mitochondrial');
  assert.equal(s12.species, 'Camponotus grandidieri');
});

// ── Gene priority ────────────────────────────────────────────────────────────

const twoGenes = (coiIdentity, s12Identity) => ({
  occurrence: occurrenceWith([
    { nucleotideSequenceID: 'coi', targetGene: 'COI' },
    { nucleotideSequenceID: 's12', targetGene: 'SSU_rRNA_12S_mitochondrial' },
  ]),
  hits: [
    hit({ sequenceID: 'coi', identity: coiIdentity, targetGene: 'coi',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 's12', identity: s12Identity, targetGene: 'ssu_rrna_12s_mitochondrial',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ],
});

const priorityOnly = {
  sequence: {
    multiSequence: {
      rule: 'priority',
      genePriority: { byKingdom: { Animalia: ['COI', 'SSU_rRNA_12S_mitochondrial'] } },
    },
  },
};

test('the higher-priority gene wins even when the other has higher identity',
  "The priority rule in its sharpest form: COI at 95% beats 12S at 99.9%. If selection "
  + "ever drifts to being identity-based, the marker with the densest reference coverage "
  + "wins by default instead of the marker that actually identifies the group.",
  async () => {
  const { occurrence, hits } = twoGenes(95, 99.9);
  const { result } = await runScript(occurrence, priorityOnly, hits);

  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
  assert.equal(result.classification.species, 'Aus bus');
});

test('gene names are matched case-insensitively',
  "The occurrence carries the GBIF vocabulary concept (COI, "
  + "SSU_rRNA_12S_mitochondrial); reference FASTA headers carry a lowercased form (coi). "
  + "The two come from different places and nothing may depend on their case agreeing, or "
  + "the priority list would quietly match no gene at all and the choice would fall "
  + "through to an arbitrary one.",
  async () => {
  // The occurrence carries the vocabulary concept (COI); reference headers are
  // lowercased (coi). Nothing may depend on the two agreeing in case.
  const { occurrence, hits } = twoGenes(95, 99.9);
  const context = { sequence: { multiSequence: { rule: 'priority',
    genePriority: { byKingdom: { Animalia: ['coi', 'ssu_rrna_12s_mitochondrial'] } } } } };

  const { result } = await runScript(occurrence, context, hits);
  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
});

test('a gene the priority list does not mention sorts last',
  "H3 at 100% identity against COI at 91%. An unlisted gene must not be treated as top "
  + "priority, which is what a naive index lookup returning -1 would do, and must not be "
  + "thrown away either. It sorts last, so it is used only when nothing better is "
  + "present.",
  async () => {
  const occurrence = occurrenceWith([
    { nucleotideSequenceID: 'h3', targetGene: 'H3' },
    { nucleotideSequenceID: 'coi', targetGene: 'COI' },
  ]);
  const hits = [
    hit({ sequenceID: 'h3', identity: 100, targetGene: 'h3',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'coi', identity: 91, targetGene: 'coi',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
  ];
  const { result } = await runScript(occurrence, priorityOnly, hits);

  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
});

test('two genes agreeing on a species are left at species',
  "The control for every demotion rule in this file: when two markers independently "
  + "clear their floors and name the same species, nothing cuts the call back. Without "
  + "it, a change that demoted too eagerly could still pass all the tests that check "
  + "demotion happens.",
  async () => {
  const occurrence = occurrenceWith([
    { nucleotideSequenceID: 'coi', targetGene: 'COI' },
    { nucleotideSequenceID: 's12', targetGene: 'SSU_rRNA_12S_mitochondrial' },
  ]);
  const hits = [
    hit({ sequenceID: 'coi', identity: 99, targetGene: 'coi',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 's12', identity: 97, targetGene: 'ssu_rrna_12s_mitochondrial',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
  ];
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.species, 'Aus bus');
  assert.equal(result.diagnostics.demotedTo, null);
});

// ── The tie window, per sequence ─────────────────────────────────────────────

const oneSequence = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene: 'COI' }]);

test('a rival one mismatch further from the query does not join the tie',
  "The tie is decided on a mismatch count, not an identity percentage, and this is why. "
  + "A percentage window cannot be correct at two query lengths at once: half an identity "
  + "point is one mismatch at 195 bp, two at 390 bp and a third of a mismatch at 80 bp, "
  + "and a single run sees all three. Measured on 263 real herring ASVs, the percentage "
  + "rule demoted 34 of them and the mismatch rule demotes 11; the 23 in between each had "
  + "a rival exactly one mismatch further away, which a discriminating position genuinely "
  + "rules out.",
  async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 99.5, mismatches: 1,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 99.0, mismatches: 2,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.species, 'Aus bus');
});

test('an equal-mismatch rival of another species demotes to genus',
  "The other half of the same rule. When two references of different species sit at the "
  + "same distance from the query, nothing in the alignment separates them and genus is "
  + "the honest answer. The width of the tie is reported alongside, so that a two-species "
  + "tie can be handled differently downstream from a nineteen-species one.",
  async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 99.5, mismatches: 1,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 99.5, mismatches: 1,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Aus');
  assert.equal(result.diagnostics.perSequence[0].tiedReferenceCount, 2);
});

test('the tie windows are read from context, not baked in',
  "All three windows, on mismatches, identity and coverage, are context parameters, so "
  + "the rule can be retuned without a code change. Widening the mismatch window to 1 "
  + "reproduces the behaviour from before December 2026 exactly, which makes that "
  + "comparison a config edit rather than a branch.",
  async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 99.5, mismatches: 1,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 99.0, mismatches: 2,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ];
  // Widening the mismatch window to 1 reproduces the pre-2026-12 behaviour.
  const context = { sequence: { tieMismatchWindow: 1 } };
  const { result } = await runScript(oneSequence, context, hits);

  assert.equal(result.classification.taxonRank, 'genus');
});

// ── Real data: a sequence shared with a Pacific congener ─────────────────────

// GBIF 5866134176, a Wadden Sea eDNA ASV the publisher called Clupea harengus:
// 195 bp of MiMammal 12S searched against the full UDB. Atlantic herring and the
// North Pacific C. pallasii match it equally well, so species cannot be asserted
// and the common ancestor — genus Clupea — is the honest answer. One ASV in the
// 51 distinct Clupea harengus sequences in that dataset behaves this way.
const herring = () => [
  fixture('fixtures/species-tie.occurrence.json'),
  fixture('fixtures/context.json'),
  fixture('fixtures/species-tie.hits.json'),
];

test('a sequence shared with a Pacific congener resolves to their common genus',
  "Real data, and the case that motivated the tie rule. GBIF 5866134176 is a Wadden Sea "
  + "eDNA ASV the publisher identified as Clupea harengus: 195 bp of MiMammal 12S that "
  + "Atlantic herring and the North Pacific C. pallasii match equally well. At that "
  + "fragment length the two cannot be separated, so the species is not asserted and "
  + "genus Clupea is returned instead. One of the 51 distinct C. harengus sequences in "
  + "that dataset behaves this way.",
  async () => {
  const { result } = await runScript(...herring());

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Clupea');
  assert.equal(result.classification.family, 'Clupeidae');
  // The rank the publisher asserted is deliberately not kept.
  assert.equal(result.classification.species, undefined);
  assert.equal(result.diagnostics.perSequence[0].tiedReferenceCount, 2);
});

test('the two references in the tie are the Atlantic and the Pacific herring',
  "Checks that the fixture actually contains the situation being claimed, so the test "
  + "cannot pass for the wrong reason. Both tied references sit at the same mismatch- "
  + "plus-gap distance from the query, which means the demotion is not an artefact of a "
  + "generous identity window: nothing in the alignment distinguishes them.",
  async () => {
  const [occurrence, context, hits] = herring();
  const best = hits.filter((h) => h.target)
    .sort((a, b) => b.identity - a.identity || b.qcov - a.qcov);
  const tied = best.filter((h) => h.identity === best[0].identity);

  assert.deepEqual(tied.map((h) => h.species).sort(), ['Clupea harengus', 'Clupea pallasii']);
  // An equal-mismatch tie, so it is not an artefact of the identity window:
  // nothing in the alignment distinguishes the two references.
  assert.deepEqual([...new Set(tied.map((h) => h.mismatches + h.gapOpens))], [2]);

  const { result } = await runScript(occurrence, context, hits);
  assert.equal(result.classification.taxonRank, 'genus');
});

test('without the Pacific congener the same sequence resolves to species',
  "The counterfactual that establishes the cause. Remove the C. pallasii references and "
  + "the same query resolves cleanly to Clupea harengus, which is also the call the "
  + "publisher made. So the demotion comes from a genuinely shared sequence rather than "
  + "from weak evidence, and the rule is not simply refusing to commit.",
  async () => {
  const [occurrence, context, hits] = herring();
  // Proves the demotion is caused by the shared sequence and not by weak
  // evidence: the Atlantic herring references on their own support a species
  // call, which is also the one the publisher made.
  const atlanticOnly = hits.filter((h) => h.species !== 'Clupea pallasii');
  const { result } = await runScript(occurrence, context, atlanticOnly);

  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.scientificName, 'Clupea harengus');
  assert.equal(result.classification.species, 'Clupea harengus');
});

// ── basedOn: the evidence, and match statistics ──────────────────────────────

test('the evidence travels with the classification, hit by hit',
  "A consumer needs to know how strong the evidence was, not only what it concluded. "
  + "Identity and query coverage travel with the classification even when the call was "
  + "demoted, so a genus call resting on a 96.8% match can be distinguished from one "
  + "resting on a 99.9% match. They sit on each basedOn entry rather than at the root "
  + "of the classification, because this call rests on two hits from two databases and "
  + "one pair of numbers at the root could only ever describe one of them.",
  async () => {
  const { result } = await runScript(...real());

  assert.equal(result.classification.identity, undefined);
  assert.equal(result.classification.qcovs, undefined);

  const { basedOn } = result.classification;
  assert.equal(basedOn[0].hit.identity, 96.8);
  assert.equal(basedOn[0].hit.qcovs, 100);
  // The second gene's evidence is no longer lost: it was what forced the demotion.
  assert.equal(basedOn.length, 2);
  assert.ok(typeof basedOn[1].hit.identity === 'number');
  // Demoted to genus, but still reporting the evidence the call rests on.
  assert.equal(result.classification.taxonRank, 'genus');
});

test('a basedOn entry carries the whole hit, not a summary of it',
  "The point of basedOn over the old attribution list is that the reference row itself "
  + "is there: the accession a curator would look up, the alignment columns, and the "
  + "atomised reference taxonomy. The hit is nested under its own key rather than "
  + "spread over the source fields because the two collide — targetGene on the source "
  + "is the gene the whole database covers, on the hit the gene of that one record.",
  async () => {
  const { result } = await runScript(...real());
  const entry = result.classification.basedOn[0];

  // The source side: the attribution, unchanged.
  assert.equal(entry.dataset, 'boldistilled_coi');
  assert.equal(entry.shortName, 'boldistilled');

  // The hit side: the reference record, whole.
  assert.ok(entry.hit.accessionNumber);
  assert.ok(entry.hit.scientificName);
  assert.equal(entry.hit.dataset, 'boldistilled_coi');
  assert.ok(typeof entry.hit.alnLen === 'number');
  // Which of the occurrence's sequences this evidence came from.
  assert.equal(entry.hit.nucleotideSequenceID,
    result.diagnostics.perSequence.find((p) => p.dataset === 'boldistilled_coi')
      .nucleotideSequenceID);
});

// The script runs in a vm realm, so arrays it returns are never reference-equal
// to this realm's Array prototype and deepEqual rejects them. Re-spread into a
// local array before comparing.
const fields = (list, key) => [...list].map((entry) => entry[key]);

test('basedOn is a list naming every source the call rests on',
  "basedOn is always a list, usually of one. Here the genus call rests on both the "
  + "COI and the 12S evidence, which come from different reference databases, so a single "
  + "field would have credited only whichever marker won the priority sort. This also "
  + "pins the join key: the dataset column on a hit reads boldistilled_coi while the "
  + "source is named boldistilled in datasets.yaml, so keying the attribution on the short "
  + "name would silently match nothing.",
  async () => {
  const { result } = await runScript(...real());
  const { basedOn } = result.classification;

  // COI and 12S disagreed, so the genus call rests on both of them and a
  // single field would have credited only BOLD.
  assert.equal(basedOn.length, 2);
  assert.deepEqual(fields(basedOn, 'dataset'), ['boldistilled_coi', 'midori2_12s']);

  // The hit's dataset column is boldistilled_coi; the source's short_name in
  // datasets.yaml is boldistilled. Keying on short_name would not have joined.
  assert.equal(basedOn[0].shortName, 'boldistilled');
  assert.equal(basedOn[0].version, 'rolling');
  assert.match(basedOn[0].citation, /BOLD/);
});

test('a call resting on one source still gets a list, of one',
  "The shape of the field never varies with the number of sources. A consumer forced to "
  + "check whether basedOn is an object or an array will eventually get it wrong, so "
  + "the single-source case is still a one-element list.",
  async () => {
  const { result } = await runScript(
    fixture('fixtures/single-gene.occurrence.json'),
    fixture('fixtures/context.json'),
    fixture('fixtures/single-gene.hits.json'));

  // 96.8% COI, under the 97% floor, so genus — but on one source either way.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.deepEqual(fields(result.classification.basedOn, 'dataset'), ['boldistilled_coi']);
});

test('a dataset the context does not know still reports its raw name',
  "The reference-source metadata in the context is a snapshot of datasets.yaml and will "
  + "go stale against a rebuilt index. When it does, basedOn loses detail such as the "
  + "version and the citation, but it never disappears: the raw dataset name and the hit "
  + "itself are still reported, so the provenance chain is degraded rather than silently "
  + "broken.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', dataset: 'some_new_db',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  // A context that has gone stale against a rebuilt index loses detail, not
  // the entry itself. Compared field by field rather than with deepEqual: the
  // script runs in a vm realm, so its plain objects are never reference-equal
  // to this realm's Object prototype.
  const { basedOn } = result.classification;
  assert.equal(basedOn.length, 1);
  assert.equal(basedOn[0].dataset, 'some_new_db');
  // Nothing from the context, but the hit is unaffected -- it came from the
  // index, not from the snapshot that went stale.
  assert.deepEqual(Object.keys(basedOn[0]), ['dataset', 'hit']);
  assert.equal(basedOn[0].hit.species, 'Aus bus');
});

test('a tie within one source is credited once, not once per reference',
  "basedOn is deduplicated by source, not by reference, and keeps that source's best "
  + "hit. The herring tie is two references that both come from MIDORI, so MIDORI is "
  + "credited once. Without this, a nineteen-species flatfish tie would carry dozens of "
  + "near-identical rows from the same database into every occurrence that hit it.",
  async () => {
  const { result } = await runScript(
    fixture('fixtures/species-tie.occurrence.json'),
    fixture('fixtures/context.json'),
    fixture('fixtures/species-tie.hits.json'));

  // Two tied references, both from MIDORI, so one entry.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.basedOn.length, 1);
  assert.equal(result.classification.basedOn[0].shortName, 'midori2');
  // The source's best hit, not the synthesized consensus match -- that one
  // names a genus no database holds a record for.
  assert.equal(result.classification.basedOn[0].hit.identity, 98.5);
  assert.equal(result.classification.basedOn[0].hit.taxonRank, 'species');
});

test('a tie spanning two databases credits both',
  "The complement of the previous test. When the tied references genuinely come from "
  + "different databases, both are credited. Together the pair pin deduplication to the "
  + "source rather than to the number of references behind it.",
  async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 99.5, mismatches: 1, dataset: 'midori2_12s',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 99.5, mismatches: 1, dataset: 'mitofish_12s',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.deepEqual(fields(result.classification.basedOn, 'shortName'),
    ['midori2', 'mitofish']);
});

// ── Identity floors per rank ─────────────────────────────────────────────────

const floors = (byGene, dflt = {}) => ({ sequence: { rankFloors: { default: dflt, byGene } } });

test('a match below the species floor for its gene is capped at genus',
  "The core of the floor rule: 96% COI against a 97% species floor. The reference names "
  + "a species, but the identity does not support asserting it, so the call is cut back "
  + "to the deepest rank that is supported. The floors exist because a database match is "
  + "evidence of relatedness rather than of identity, and a 96% COI match is routinely a "
  + "different species in the same genus.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 96, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Aus');
  assert.equal(result.classification.species, undefined);
});

test('a match that clears the floor keeps its species call',
  "The boundary is inclusive, so landing exactly on the floor is good enough. Worth "
  + "pinning explicitly: an off-by-one here would silently demote every match that falls "
  + "precisely on a configured threshold, which is where real thresholds tend to be set.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 97, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  // The floor is inclusive: exactly at it is good enough.
  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.scientificName, 'Aus bus');
});

test('a rank floored at "never" is not asserted at any identity',
  "Some markers should not assert a rank however good the match is: a 12S fragment that "
  + "matches a reference perfectly still has not distinguished it from its congeners. "
  + "That is a policy about the marker, not a threshold the evidence failed, so it is "
  + "written as `never` rather than as an unreachable number. 100% identity, the best a "
  + "match can be, and the species call is still cut back.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence,
    floors({ COI: { default: { species: 'never' } } }), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Aus');
  assert.equal(result.classification.species, undefined);
});

test('a "never" cap says so, instead of reporting an identity it never compared',
  "The reason is published — classification.remarks is what reaches a record's "
  + "identificationRemarks — so it has to be the real one. Writing the policy as an "
  + "unreachable floor works mechanically but puts `below the 101% floor` next to an "
  + "identity of 100, which reads as weak evidence, or as a misconfiguration, rather "
  + "than as a decision somebody made. This is the whole point of the sentinel.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence,
    floors({ COI: { default: { species: 'never' } } }), hits);

  assert.equal(result.diagnostics.perSequence[0].cappedFrom.floor, 'never');
  // The occurrence's gene name, the GBIF vocabulary concept, not the reference
  // header's lowercased `coi` — the published remark should carry the former.
  assert.match(result.classification.remarks, /species is not asserted for COI/);
  assert.doesNotMatch(result.classification.remarks, /%\s*floor/);
  // And it is not described as something the identity decided.
  assert.match(result.classification.remarks, /capped at the deepest rank its marker is allowed/);
  assert.doesNotMatch(result.classification.remarks, /capped at the rank its identity supports/);
});

test('"never" blocks only the rank it is set on, not the ranks above it',
  "A floor is still only ever a cap. Forbidding species must leave genus assertable on "
  + "the same evidence, or the setting would be a way to silence a marker rather than to "
  + "bound what it claims.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence,
    floors({ COI: { default: { species: 'never', genus: 90 } } }), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.genus, 'Aus');
  assert.equal(result.classification.family, 'Fidae');
});

test('"never" falls through to the next rank the reference states, not to genus',
  "Capping is to the deepest rank the REFERENCE names, so `never` on species does not "
  + "mean 'always genus'. 393 references in the index state a species with no genus — "
  + "its2_global, mitofish_12s, pr2_18s and boldistilled_coi all contain some — and for "
  + "those the call lands at family. Asserting a genus the reference never named would "
  + "be inventing one.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence,
    floors({ COI: { default: { species: 'never' } } }), hits);

  assert.equal(result.classification.taxonRank, 'family');
  assert.equal(result.classification.scientificName, 'Fidae');
});

test('a floor that is neither a number nor "never" is refused',
  "Any other string compares false against every identity, so a typo such as `nevr` "
  + "would act as a silent `never` and quietly stop a rank from ever being asserted — "
  + "indistinguishable, in the output, from a marker that genuinely never resolves that "
  + "deep. A configuration error has to be loud.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  await assert.rejects(
    () => runScript(oneSequence, floors({ COI: { default: { species: 'nevr' } } }), hits),
    /must be a number or "never"/);
});

test('floors are per gene, so the same identity caps one marker and not another',
  "98% identity means very different things in different markers. It is a comfortable "
  + "species-level match in COI and nowhere near one in 18S, which is far more conserved. "
  + "The same number therefore has to produce different answers per gene, which is why "
  + "floors are configured per target gene instead of as a single global threshold.",
  async () => {
  const byGene = { COI: { default: { species: 97 } },
    SSU_rRNA_18S_eukaryotic: { default: { species: 99.5 } } };
  const at = async (targetGene) => {
    const hits = [hit({ sequenceID: 'seq1', identity: 98, targetGene,
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
    const occ = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene }]);
    const { result } = await runScript(occ, floors(byGene), hits);
    return result.classification.taxonRank;
  };

  assert.equal(await at('COI'), 'species');
  assert.equal(await at('SSU_rRNA_18S_eukaryotic'), 'genus');
});

test('a taxon group overrides the gene-wide floor',
  "The second dimension of the floors: the right COI threshold is not the same for "
  + "animals as for plants, so a per-kingdom value beats the gene-wide default where one "
  + "is configured. The mechanism is tested here, but the shipped numbers are still "
  + "provisional and the per-kingdom table is wired up and seeded empty.",
  async () => {
  const byGene = { COI: { default: { species: 97 }, byKingdom: { Plantae: { species: 99.5 } } } };
  const at = async (kingdom) => {
    const hits = [hit({ sequenceID: 'seq1', identity: 98, targetGene: 'coi',
      kingdom, genus: 'Aus', species: 'Aus bus' })];
    const { result } = await runScript(oneSequence, floors(byGene), hits);
    return result.classification.taxonRank;
  };

  assert.equal(await at('Animalia'), 'species');
  assert.equal(await at('Plantae'), 'genus');
});

test('a gene with no floor configured is never capped',
  "The default has to be to leave a call alone rather than to cap it. Otherwise adding "
  + "floors would silently change the answer for every marker nobody has set a threshold "
  + "for yet, which, with the per-kingdom table still empty, is most of them.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 70, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({}), hits);

  // Adding floors must not change the answer for a marker nobody has set one
  // for -- otherwise the default would silently be "cap everything".
  assert.equal(result.classification.taxonRank, 'species');
});

test('a floor only ever caps, it never promotes a call',
  "A floor is a ceiling on confidence, not a claim. A reference identified only to "
  + "genus and matched at 100% stays at genus: clearing a species floor cannot invent a "
  + "species the reference never carried. The rule may only ever make a call shallower.",
  async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  // The reference is identified to genus; clearing a species floor cannot
  // invent a species for it.
  assert.equal(result.classification.taxonRank, 'genus');
});

test('the floor and the tie rule both apply, and the shallower one wins',
  "The two demotion rules are independent and can both fire on the same sequence. Here "
  + "the tie spans two genera, so the tie rule reaches family, while the species floor on "
  + "its own would have stopped at genus. The deeper cut has to win; taking either rule's "
  + "answer in isolation would over-claim.",
  async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 96, mismatches: 4, targetGene: 'coi',
      kingdom: 'Animalia', family: 'Fidae', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 96, mismatches: 4, targetGene: 'coi',
      kingdom: 'Animalia', family: 'Fidae', genus: 'Bus', species: 'Bus cus' }),
  ];
  // The tie spans two genera, so the tie rule demotes to family. The species
  // floor would only have reached genus; the deeper cut must hold.
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  assert.equal(result.classification.taxonRank, 'family');
  assert.equal(result.classification.scientificName, 'Fidae');
});

test('the herring tie is a tie, not a cap',
  "Three different things can push a call above species, and they have to stay "
  + "distinguishable in the diagnostics: a floor cap, a tie between references, and "
  + "disagreement between sequences. The herring ASV matches at 98.5%, clearing the 98% "
  + "floor for 12S, so its genus call comes from two indistinguishable references and not "
  + "from weak evidence.",
  async () => {
  const { result } = await runScript(
    fixture('fixtures/species-tie.occurrence.json'),
    fixture('fixtures/context.json'),
    fixture('fixtures/species-tie.hits.json'));

  // 98.5% clears the 98% 12S floor, so the genus call comes from the two
  // indistinguishable references, not from weak evidence. The two reasons for
  // landing above species must stay distinguishable.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.diagnostics.perSequence[0].cappedFrom, null);
  assert.equal(result.diagnostics.perSequence[0].tiedReferenceCount, 2);
});

// ── Nothing to identify ──────────────────────────────────────────────────────

test('an occurrence with no sequences yields no classification',
  "Return null with a stated reason rather than throwing or returning an empty object. "
  + "The batch job runs this over millions of occurrences, where a thrown error is a lost "
  + "record while a null with a reason is a recorded answer.",
  async () => {
  const { result } = await runScript(occurrenceWith([]), fixture('fixtures/context.json'), []);

  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_USABLE_SEQUENCES');
});

test('sequences that were searched and all missed yield no classification',
  "A miss is a final answer and has to be distinguishable both from a crash and from "
  + "not having been searched. The batch job emits a row with a null target for a "
  + "sequence that was searched and matched nothing, and the resolver turns that into "
  + "NO_MATCHES, which is itself information: the reference database does not cover this "
  + "sequence.",
  async () => {
  const occurrence = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene: 'COI' }]);
  const hits = [{ nucleotideSequenceID: 'seq1', hitRank: null, target: null }];
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);

  // A miss is a final answer, and must be distinguishable from a crash.
  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_MATCHES');
});

test('a sequence flagged invalid is excluded before its hits are read',
  "Exclusion happens on the occurrence's sequence list, before any hit belonging to it "
  + "is considered. In the other order, a hit for a sequence that had already been "
  + "rejected could still reach the consensus and change the answer.",
  async () => {
  const occurrence = occurrenceWith([
    { nucleotideSequenceID: 'bad', targetGene: 'COI', invalid: true },
  ]);
  const hits = [hit({ sequenceID: 'bad', kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_USABLE_SEQUENCES');
});

test('the gbifID is echoed so a batched caller can key the result',
  "The batch endpoint classifies many occurrences in one call and has to match the "
  + "answers back to their inputs. Echoing the identifier means a caller never has to "
  + "depend on response ordering.",
  async () => {
  const { result } = await runScript(...real());
  assert.equal(result.gbifID, '1413807517');
});

// ── Kingdom aliases ──────────────────────────────────────────────────────────

/** A context whose byGene floors differ per kingdom, with an alias table. */
const kingdomFloors = (byKingdom, map) => ({
  sequence: {
    rankFloors: {
      default: {},
      byGene: { ITS_region: { default: { species: 99 }, byKingdom } },
    },
    kingdomAliases: { map },
  },
});

const itsHit = (kingdom, identity) => [hit({
  sequenceID: 'seq1', identity, targetGene: 'ITS_region', kingdom,
  family: 'Fidae', genus: 'Aus', species: 'Aus bus',
})];

const itsSeq = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene: 'ITS_region' }]);

test('a per-kingdom floor overrides the gene default for that kingdom alone',
  "This is the point of nesting byKingdom inside byGene. ITS resolves species in fungi "
  + "far more reliably than in plants, so one ITS threshold cannot serve both. The gene "
  + "default here is a strict 99%; Fungi relaxes it to 98, and a 98.5% fungal match keeps "
  + "its species name while the same match in any other kingdom would not.",
  async () => {
  const ctx = kingdomFloors({ Fungi: { species: 98 } }, {});
  const { result } = await runScript(itsSeq, ctx, itsHit('Fungi', 98.5));

  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.scientificName, 'Aus bus');
});

test('a kingdom with no block of its own falls back to the gene default',
  "The byKingdom merge is per rank and most-specific-wins, so an absent kingdom is not "
  + "an error and not an empty floor set -- it simply inherits. Without this, adding one "
  + "kingdom override would silently disable the floors for every other kingdom.",
  async () => {
  const ctx = kingdomFloors({ Fungi: { species: 98 } }, {});
  const { result } = await runScript(itsSeq, ctx, itsHit('Plantae', 98.5));

  // 98.5 clears the Fungi floor but not the 99% gene default that Plantae inherits.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.diagnostics.perSequence[0].cappedFrom.floor, 99);
});

test('a reference-header kingdom is translated before the block is looked up',
  "The `kingdom` column carries whatever the source wrote, and the sources disagree: "
  + "its2_global and UNITE say Viridiplantae for all 366,941 of their plant sequences, "
  + "PR2 says Archaeplastida, RefSeq says Pseudomonadati. The byKingdom blocks are "
  + "written in one vocabulary, so without this translation a Plantae block would match "
  + "nothing in the index and fail silently -- the worst kind of failure, because the "
  + "floors still apply, just the wrong ones.",
  async () => {
  const ctx = kingdomFloors(
    { Plantae: { species: 99.8 } }, { Viridiplantae: 'Plantae' });
  const { result } = await runScript(itsSeq, ctx, itsHit('Viridiplantae', 99.5));

  // 99.5 clears the 99% gene default, so only the aliased Plantae floor can cap it.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.diagnostics.perSequence[0].cappedFrom.floor, 99.8);
});

test('an unmapped kingdom is left alone rather than forced into one',
  "PR2's Obazoa spans animals, fungi and protists, so no single kingdom is right for it. "
  + "An alias table that guessed would apply a confidently wrong floor. Returning the "
  + "string unchanged means it misses every block and inherits the gene default, which "
  + "is the honest answer.",
  async () => {
  const ctx = kingdomFloors(
    { Plantae: { species: 99.8 } }, { Viridiplantae: 'Plantae' });
  const { result } = await runScript(itsSeq, ctx, itsHit('Obazoa', 99.5));

  // Unaliased and unmatched, so the 99% gene default applies and 99.5 clears it.
  assert.equal(result.classification.taxonRank, 'species');
});

test('the alias table also selects the gene priority list',
  "Gene priority is keyed on kingdom too, and had the same defect. A plant record whose "
  + "best hit says Viridiplantae would miss the Plantae list and fall back to the default "
  + "one, which leads with COI -- an animal barcode. Both lookups must translate, or "
  + "fixing the floors would leave the priority quietly wrong.",
  async () => {
  const occ = occurrenceWith([
    { nucleotideSequenceID: 'seqA', targetGene: 'COI' },
    { nucleotideSequenceID: 'seqB', targetGene: 'rbcL' },
  ]);
  const ctx = {
    sequence: {
      kingdomAliases: { map: { Viridiplantae: 'Plantae' } },
      multiSequence: {
        rule: 'priority-then-demote',
        genePriority: { default: ['COI'], byKingdom: { Plantae: ['rbcL', 'COI'] } },
      },
    },
  };
  const hits = [
    hit({ sequenceID: 'seqA', identity: 100, targetGene: 'coi',
      kingdom: 'Viridiplantae', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seqB', identity: 100, targetGene: 'rbcl',
      kingdom: 'Viridiplantae', genus: 'Aus', species: 'Aus bus' }),
  ];
  const { result } = await runScript(occ, ctx, hits);

  // rbcL leads for plants; without the alias the default list would pick COI.
  assert.equal(result.diagnostics.taxonGroup, 'Plantae');
  assert.equal(result.diagnostics.selectedTargetGene, 'rbcL');
});

test('the shipped alias table only maps onto kingdoms that are used',
  "A guard on the context rather than the code. An alias pointing at a kingdom no "
  + "byKingdom block mentions does nothing, and an alias whose key equals its value is "
  + "noise. Either means the table and the blocks have drifted apart, which is invisible "
  + "at runtime because a miss just falls through to the default.",
  async () => {
  const ctx = fixture('fixtures/context.json');
  const map = ctx.sequence.kingdomAliases.map;
  const used = new Set(Object.keys(ctx.sequence.multiSequence.genePriority.byKingdom));
  for (const gene of Object.values(ctx.sequence.rankFloors.byGene)) {
    for (const k of Object.keys(gene.byKingdom || {})) used.add(k);
  }

  for (const [from, to] of Object.entries(map)) {
    assert.notEqual(from, to, `${from} is aliased to itself`);
    assert.ok(used.has(to), `${from} is aliased to ${to}, which no byKingdom block uses`);
  }
});

// ── Runner compatibility ─────────────────────────────────────────────────────

test('the script stays loadable by the Pragma runner',
  "A static check rather than a behavioural one. The runner evaluates a single script "
  + "with run() at the top level and gives it no module system, so an import or export "
  + "keyword would fail there while still working under a harness that loads the file as "
  + "a module. It also pins the signature the runner calls.",
  async () => {
  // The runner evaluates one script with run() at the top level. A module
  // keyword would make it fail there but not necessarily here.
  assert.ok(!/^\s*(import|export)\s/m.test(SCRIPT_SOURCE),
    'sequence-resolver.js must not use import or export');
  assert.match(SCRIPT_SOURCE, /function run\(occurrence, context, hits\)/);
});

test('a tie consensus carries the ranks the tied references agreed on',
  "Found on real data: a fungal ITS2 sequence matched three references at 100% "
  + "identity and came back as domain Eukaryota. The tie consensus was phylum "
  + "Basidiomycota, but the synthesized match copied its rank fields from the best "
  + "hit -- a MIDORI reference, whose headers fill family/genus/species and leave "
  + "kingdom, phylum, class and order empty. So the match said taxonRank 'phylum', "
  + "scientificName 'Basidiomycota', and phylum '' at the same time. Everything "
  + "downstream reads match[rank] and skips ranks the reference does not state, so "
  + "the rank cap found only domain populated and demoted a 100% call to Eukaryota, "
  + "and the gene-priority lookup found no kingdom and used the default list instead "
  + "of the Fungi one. The consensus walk already knows the agreed values at every "
  + "rank above the consensus; it must write them.",
  async () => {
  const hits = [
    // MIDORI-shaped: no kingdom, no phylum, no class, no order.
    hit({ hitRank: 1, identity: 100, dataset: 'midori2_16s', targetGene: 'its2',
          domain: 'Eukaryota',
          family: 'Cystofilobasidiaceae', genus: 'Curvibasidium',
          species: 'Curvibasidium cygneicollum' }),
    // UNITE/RefSeq-shaped: state the full lineage, and disagree from class down,
    // which is what stops the consensus at phylum.
    hit({ hitRank: 2, identity: 100, dataset: 'unite_its', targetGene: 'its2',
          domain: 'Eukaryota', kingdom: 'Fungi', phylum: 'Basidiomycota',
          clazz: 'Tremellomycetes', order: 'Tremellales',
          family: 'Trimorphomycetaceae', genus: 'Apiotrichum',
          species: 'Apiotrichum futronense' }),
    hit({ hitRank: 3, identity: 100, dataset: 'refseq_its', targetGene: 'its2',
          domain: 'Eukaryota', kingdom: 'Fungi', phylum: 'Basidiomycota',
          clazz: 'Cystofilobasidiomycetes', order: 'Cystofilobasidiales',
          family: 'Mrakiaceae', genus: 'Curvibasidium',
          species: 'Curvibasidium cygneicollum' }),
  ];
  const occurrence = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene: 'ITS2' }]);
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);
  const c = result.classification;

  // The two genera differ, so stopping at phylum is correct.
  assert.equal(c.taxonRank, 'phylum', `expected phylum, got ${c.taxonRank} ${c.scientificName}`);
  assert.equal(c.scientificName, 'Basidiomycota');
  // The agreed ranks above the consensus must be present, not inherited empty.
  assert.equal(c.phylum, 'Basidiomycota', 'the consensus rank field is empty');
  assert.equal(c.kingdom, 'Fungi', 'the kingdom the tied references agreed on was dropped');
});

test('a best hit that states no kingdom falls through to one that does',
  "The gene-priority list is keyed on kingdom, and the kingdom was read from the best "
  + "match alone. Sources differ in which ranks they fill -- a MIDORI header states "
  + "family, genus and species and leaves kingdom empty -- so a fungal sequence whose "
  + "best reference happens to come from such a source got no group at all, and with it "
  + "the default gene list, which leads with COI. The function's own contract is that "
  + "the first reference to STATE a kingdom decides; it was only ever applied across "
  + "sequences, never across the matches within one.",
  async () => {
  const occ = occurrenceWith([{ nucleotideSequenceID: 'seqA', targetGene: 'ITS2' }]);
  const ctx = { sequence: { multiSequence: { rule: 'priority-then-demote',
    genePriority: { default: ['COI'], byKingdom: { Fungi: ['ITS2', 'COI'] } } } } };
  const hits = [
    // Best, and states no kingdom. Lower-identity second so no tie forms and
    // topMatches[0] stays this raw match rather than a consensus.
    hit({ sequenceID: 'seqA', hitRank: 1, identity: 100, targetGene: 'its2',
          dataset: 'midori2_16s', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seqA', hitRank: 2, identity: 97, targetGene: 'its2',
          dataset: 'unite_its', kingdom: 'Fungi', genus: 'Aus', species: 'Aus bus' }),
  ];
  const { result } = await runScript(occ, ctx, hits);

  assert.equal(result.diagnostics.taxonGroup, 'Fungi');
});

test('a kingdom that is stated is not overridden by a later match',
  "The fall-through above must trigger on a reference that states NOTHING, never on one "
  + "whose kingdom simply has no block. PR2's Obazoa spans animals, fungi and protists: "
  + "it is a real answer, and the honest response is the default list, not a hunt through "
  + "weaker hits for a kingdom that happens to be configured.",
  async () => {
  const occ = occurrenceWith([{ nucleotideSequenceID: 'seqA', targetGene: 'ITS2' }]);
  const ctx = { sequence: { multiSequence: { rule: 'priority-then-demote',
    genePriority: { default: ['COI'], byKingdom: { Fungi: ['ITS2', 'COI'] } } } } };
  const hits = [
    hit({ sequenceID: 'seqA', hitRank: 1, identity: 100, targetGene: 'its2',
          kingdom: 'Obazoa', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seqA', hitRank: 2, identity: 97, targetGene: 'its2',
          kingdom: 'Fungi', genus: 'Aus', species: 'Aus bus' }),
  ];
  const { result } = await runScript(occ, ctx, hits);

  assert.equal(result.diagnostics.taxonGroup, null);
});
