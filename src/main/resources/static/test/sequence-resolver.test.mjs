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

test('neither gene reaches species, and both agree the genus is Camponotus', async () => {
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

test('both genes are capped at the rank their identity supports', async () => {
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

test('a sequence that was searched and matched nothing is left out', async () => {
  const { result } = await runScript(...real());
  const ids = result.diagnostics.perSequence.map((p) => p.nucleotideSequenceID);

  // H3 is a real gene on this occurrence that the reference database does not
  // cover, so its row carries a null target rather than being absent.
  assert.ok(!ids.includes(H3_SEQ));
  assert.equal(ids.length, 2);
});

test('COI is chosen over 12S by the Animalia gene priority', async () => {
  const { result } = await runScript(...real());

  assert.equal(result.diagnostics.taxonGroup, 'Animalia');
  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
  assert.equal(result.diagnostics.selectedSequenceID, COI_SEQ);
});

test('the empty ranks of either reference source do not collapse the consensus', async () => {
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

test('the occurrence is left carrying the classification', async () => {
  const { result, occurrence } = await runScript(...real());
  assert.deepEqual(occurrence.dnaClassification, result.classification);
});

test('dataset and target gene keep their underscores', async () => {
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

test('the higher-priority gene wins even when the other has higher identity', async () => {
  const { occurrence, hits } = twoGenes(95, 99.9);
  const { result } = await runScript(occurrence, priorityOnly, hits);

  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
  assert.equal(result.classification.species, 'Aus bus');
});

test('gene names are matched case-insensitively', async () => {
  // The occurrence carries the vocabulary concept (COI); reference headers are
  // lowercased (coi). Nothing may depend on the two agreeing in case.
  const { occurrence, hits } = twoGenes(95, 99.9);
  const context = { sequence: { multiSequence: { rule: 'priority',
    genePriority: { byKingdom: { Animalia: ['coi', 'ssu_rrna_12s_mitochondrial'] } } } } };

  const { result } = await runScript(occurrence, context, hits);
  assert.equal(result.diagnostics.selectedTargetGene, 'COI');
});

test('a gene the priority list does not mention sorts last', async () => {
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

test('two genes agreeing on a species are left at species', async () => {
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

test('a rival one mismatch further from the query does not join the tie', async () => {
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

test('an equal-mismatch rival of another species demotes to genus', async () => {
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

test('the tie windows are read from context, not baked in', async () => {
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

test('a sequence shared with a Pacific congener resolves to their common genus', async () => {
  const { result } = await runScript(...herring());

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Clupea');
  assert.equal(result.classification.family, 'Clupeidae');
  // The rank the publisher asserted is deliberately not kept.
  assert.equal(result.classification.species, undefined);
  assert.equal(result.diagnostics.perSequence[0].tiedReferenceCount, 2);
});

test('the two references in the tie are the Atlantic and the Pacific herring', async () => {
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

test('without the Pacific congener the same sequence resolves to species', async () => {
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

// ── Attribution and match statistics ─────────────────────────────────────────

test('the classification carries the identity and coverage of the selected hit', async () => {
  const { result } = await runScript(...real());

  assert.equal(result.classification.identity, 96.8);
  assert.equal(result.classification.qcovs, 100);
  // Demoted to genus, but still reporting the evidence the call rests on.
  assert.equal(result.classification.taxonRank, 'genus');
});

// The script runs in a vm realm, so arrays it returns are never reference-equal
// to this realm's Array prototype and deepEqual rejects them. Re-spread into a
// local array before comparing.
const fields = (list, key) => [...list].map((entry) => entry[key]);

test('attribution is a list naming every source the call rests on', async () => {
  const { result } = await runScript(...real());
  const { attribution } = result.classification;

  // COI and 12S disagreed, so the genus call rests on both of them and a
  // single field would have credited only BOLD.
  assert.equal(attribution.length, 2);
  assert.deepEqual(fields(attribution, 'dataset'), ['boldistilled_coi', 'midori2_12s']);

  // The hit's dataset column is boldistilled_coi; the source's short_name in
  // datasets.yaml is boldistilled. Keying on short_name would not have joined.
  assert.equal(attribution[0].shortName, 'boldistilled');
  assert.equal(attribution[0].version, 'rolling');
  assert.match(attribution[0].citation, /BOLD/);
});

test('a call resting on one source still gets a list, of one', async () => {
  const { result } = await runScript(
    fixture('fixtures/single-gene.occurrence.json'),
    fixture('fixtures/context.json'),
    fixture('fixtures/single-gene.hits.json'));

  // 96.8% COI, under the 97% floor, so genus — but on one source either way.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.deepEqual(fields(result.classification.attribution, 'dataset'), ['boldistilled_coi']);
});

test('a dataset the context does not know still reports its raw name', async () => {
  const hits = [hit({ sequenceID: 'seq1', dataset: 'some_new_db',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  // A context that has gone stale against a rebuilt index loses detail, not
  // the attribution itself. Compared field by field rather than with
  // deepEqual: the script runs in a vm realm, so its plain objects are never
  // reference-equal to this realm's Object prototype.
  const { attribution } = result.classification;
  assert.equal(attribution.length, 1);
  assert.equal(attribution[0].dataset, 'some_new_db');
  assert.deepEqual(Object.keys(attribution[0]), ['dataset']);
});

test('a tie within one source is credited once, not once per reference', async () => {
  const { result } = await runScript(
    fixture('fixtures/species-tie.occurrence.json'),
    fixture('fixtures/context.json'),
    fixture('fixtures/species-tie.hits.json'));

  // Two tied references, both from MIDORI, so one entry.
  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.identity, 98.5);
  assert.equal(result.classification.attribution.length, 1);
  assert.equal(result.classification.attribution[0].shortName, 'midori2');
});

test('a tie spanning two databases credits both', async () => {
  const hits = [
    hit({ sequenceID: 'seq1', hitRank: 1, identity: 99.5, mismatches: 1, dataset: 'midori2_12s',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' }),
    hit({ sequenceID: 'seq1', hitRank: 2, identity: 99.5, mismatches: 1, dataset: 'mitofish_12s',
      kingdom: 'Animalia', genus: 'Aus', species: 'Aus cus' }),
  ];
  const { result } = await runScript(oneSequence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.deepEqual(fields(result.classification.attribution, 'shortName'),
    ['midori2', 'mitofish']);
});

// ── Identity floors per rank ─────────────────────────────────────────────────

const floors = (byGene, dflt = {}) => ({ sequence: { rankFloors: { default: dflt, byGene } } });

test('a match below the species floor for its gene is capped at genus', async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 96, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  assert.equal(result.classification.taxonRank, 'genus');
  assert.equal(result.classification.scientificName, 'Aus');
  assert.equal(result.classification.species, undefined);
});

test('a match that clears the floor keeps its species call', async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 97, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  // The floor is inclusive: exactly at it is good enough.
  assert.equal(result.classification.taxonRank, 'species');
  assert.equal(result.classification.scientificName, 'Aus bus');
});

test('floors are per gene, so the same identity caps one marker and not another', async () => {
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

test('a taxon group overrides the gene-wide floor', async () => {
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

test('a gene with no floor configured is never capped', async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 70, targetGene: 'coi',
    kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(oneSequence, floors({}), hits);

  // Adding floors must not change the answer for a marker nobody has set one
  // for -- otherwise the default would silently be "cap everything".
  assert.equal(result.classification.taxonRank, 'species');
});

test('a floor only ever caps, it never promotes a call', async () => {
  const hits = [hit({ sequenceID: 'seq1', identity: 100, targetGene: 'coi',
    kingdom: 'Animalia', family: 'Fidae', genus: 'Aus' })];
  const { result } = await runScript(oneSequence, floors({ COI: { default: { species: 97 } } }), hits);

  // The reference is identified to genus; clearing a species floor cannot
  // invent a species for it.
  assert.equal(result.classification.taxonRank, 'genus');
});

test('the floor and the tie rule both apply, and the shallower one wins', async () => {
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

test('the herring tie is a tie, not a cap', async () => {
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

test('an occurrence with no sequences yields no classification', async () => {
  const { result } = await runScript(occurrenceWith([]), fixture('fixtures/context.json'), []);

  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_USABLE_SEQUENCES');
});

test('sequences that were searched and all missed yield no classification', async () => {
  const occurrence = occurrenceWith([{ nucleotideSequenceID: 'seq1', targetGene: 'COI' }]);
  const hits = [{ nucleotideSequenceID: 'seq1', hitRank: null, target: null }];
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);

  // A miss is a final answer, and must be distinguishable from a crash.
  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_MATCHES');
});

test('a sequence flagged invalid is excluded before its hits are read', async () => {
  const occurrence = occurrenceWith([
    { nucleotideSequenceID: 'bad', targetGene: 'COI', invalid: true },
  ]);
  const hits = [hit({ sequenceID: 'bad', kingdom: 'Animalia', genus: 'Aus', species: 'Aus bus' })];
  const { result } = await runScript(occurrence, fixture('fixtures/context.json'), hits);

  assert.equal(result.classification, null);
  assert.equal(result.diagnostics.reason, 'NO_USABLE_SEQUENCES');
});

test('the gbifID is echoed so a batched caller can key the result', async () => {
  const { result } = await runScript(...real());
  assert.equal(result.gbifID, '1413807517');
});

// ── Runner compatibility ─────────────────────────────────────────────────────

test('the script stays loadable by the Pragma runner', async () => {
  // The runner evaluates one script with run() at the top level. A module
  // keyword would make it fail there but not necessarily here.
  assert.ok(!/^\s*(import|export)\s/m.test(SCRIPT_SOURCE),
    'sequence-resolver.js must not use import or export');
  assert.match(SCRIPT_SOURCE, /function run\(occurrence, context, hits\)/);
});
