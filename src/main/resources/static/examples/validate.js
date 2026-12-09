// Quality checks: returns a list of issues found on the occurrence.
// `occurrence` and `context` are passed in from the REST request.
function run(occurrence, context) {
  const issues = [];
  const lat = Number(occurrence.decimalLatitude);
  const lon = Number(occurrence.decimalLongitude);

  if (Number.isNaN(lat) || lat < -90 || lat > 90) issues.push('LATITUDE_OUT_OF_RANGE');
  if (Number.isNaN(lon) || lon < -180 || lon > 180) issues.push('LONGITUDE_OUT_OF_RANGE');
  if (lat === 0 && lon === 0) issues.push('ZERO_COORDINATE');

  if (occurrence.coordinateUncertaintyInMeters > context.maxUncertaintyMeters) {
    issues.push('COORDINATE_UNCERTAINTY_TOO_HIGH');
  }

  const country = (occurrence.countryCode || '').toUpperCase();
  if (context.allowedCountries && !context.allowedCountries.includes(country)) {
    issues.push('COUNTRY_NOT_ALLOWED');
  }

  if (occurrence.eventDate && occurrence.eventDate > context.now) {
    issues.push('EVENT_DATE_IN_FUTURE');
  }

  console.log(`Checked ${occurrence.occurrenceID}: ${issues.length} issue(s)`);
  return { valid: issues.length === 0, issues };
}
