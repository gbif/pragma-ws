// Resolves an identification from vsearch hits (see org.gbif.vsearch.Hit).
// Keeps the hits that pass the identity/coverage thresholds in context.sequence, then returns the
// lowest rank on which all of them agree. Writes the outcome onto the occurrence.
const RANKS = ['species', 'genus', 'family', 'order', 'class', 'phylum', 'kingdom'];

function run(occurrence, context, hits) {
  const cfg = context.sequence ?? {};
  const minIdentity = cfg.minIdentity ?? 99;      // vsearch identity is a percentage
  const minQcov = cfg.minQueryCoverage ?? 90;     // query coverage, also a percentage

  // A query with no hit has a null target; skip those rows.
  const accepted = hits
    .filter((h) => h.target != null)
    .filter((h) => h.identity >= minIdentity && h.qcov >= minQcov)
    .sort((a, b) => a.hitRank - b.hitRank);

  console.log(`${accepted.length} of ${hits.length} hits pass identity >= ${minIdentity}, qcov >= ${minQcov}`);

  if (accepted.length === 0) {
    occurrence.sequenceIdentification = null;
    return { resolved: false, reason: 'NO_HIT_ABOVE_THRESHOLD' };
  }

  for (const rank of RANKS) {
    const names = new Set(accepted.map((h) => h[rank]).filter(Boolean));
    if (names.size === 1) {
      const name = [...names][0];
      const resolution = {
        resolved: true,
        nucleotideSequenceID: accepted[0].nucleotideSequenceID,
        rank,
        name,
        hitCount: accepted.length,
        bestIdentity: Math.max(...accepted.map((h) => h.identity)),
        targets: accepted.map((h) => h.target),
      };
      occurrence.sequenceIdentification = { rank, name, bestIdentity: resolution.bestIdentity };
      return resolution;
    }
    console.log(`conflict at ${rank}: ${[...names].join(', ')}`);
  }
  return { resolved: false, reason: 'NO_CONSENSUS' };
}
