// Async scripts: if run() returns a Promise (or the last expression is one),
// the service waits for it and returns the resolved value. A rejection is reported as an error.
const lookupKingdom = async (name) => {
  // stand-in for an async lookup; there are no timers or network in the sandbox
  const table = { Puma: 'Animalia', Quercus: 'Plantae' };
  return table[name.trim().split(' ')[0]] ?? null;
};

async function run(occurrence, context) {
  const expected = await lookupKingdom(occurrence.scientificName);
  if (expected === null) {
    throw new Error(`Unknown genus in "${occurrence.scientificName}"`);
  }
  const matches = expected === occurrence.kingdom;
  console.log(`kingdom check: expected ${expected}, got ${occurrence.kingdom}`);
  return { matches, expected };
}
