/**
 * Builders for synthetic test data.
 *
 * Pure: no filesystem, no network, no environment. Mirrored into pragma-ws
 * alongside the test file, so only harness.mjs differs between the repos.
 */
/**
 * A synthetic hit row in the shape of the Iceberg hits table: the Hit columns
 * plus the atomised reference-header columns.
 */
export function hit({
  sequenceID = 'seq1', hitRank = 1, identity = 100, qcov = 100,
  mismatches = 0, gapOpens = 0, dataset = 'test_db', targetGene = 'coi',
  domain = null, kingdom = null, phylum = null, clazz = null, order = null,
  family = null, genus = null, species = null, scientificName = null,
} = {}) {
  return {
    nucleotideSequenceID: sequenceID,
    hitRank,
    target: `REF${hitRank}|ACC${hitRank}|${scientificName ?? species ?? 'x'}`,
    identity,
    alnLen: 500,
    mismatches,
    gapOpens,
    qcov,
    tcov: qcov,
    qilo: 1, qihi: 500, tilo: 1, tihi: 500,
    refId: `REF${hitRank}`,
    accessionNumber: `ACC${hitRank}`,
    scientificName: scientificName ?? species,
    decimalLatitude: null, decimalLongitude: null,
    typeStatus: null, catalogueNumber: null, identifiedBy: null,
    taxonRank: species ? 'species' : 'genus',
    country: null, locality: null, basisOfRecord: null,
    higherClassification: null,
    dataset,
    targetGene,
    domain, kingdom, phylum, class: clazz, order, family, genus, species,
    udbVersion: 'test/1', vsearchVersion: '2.30.4', runTs: '2026-12-09T00:00:00+00:00',
  };
}

/** An occurrence carrying the given sequences. */
export function occurrenceWith(sequences, extra = {}) {
  return Object.assign(
    {
      gbifID: '1',
      nucleotideSequence: sequences.map((s) =>
        Object.assign({ invalid: false }, s)),
    },
    extra
  );
}
