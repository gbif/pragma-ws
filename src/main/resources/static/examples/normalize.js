// Cleans up the occurrence in place. Changes show up in the response's `occurrence` field.
// No run() function here: the value of the last expression is the result.
occurrence.scientificName = occurrence.scientificName.trim().replace(/\s+/g, ' ');
occurrence.countryCode = occurrence.countryCode?.toUpperCase();
occurrence.individualCount = parseInt(occurrence.individualCount, 10);
occurrence.recordedBy = occurrence.recordedBy?.split('|').map(s => s.trim());
occurrence.processedBy = context.user;

console.log('normalized', occurrence.gbifID);
({ changed: ['scientificName', 'countryCode', 'individualCount', 'recordedBy', 'processedBy'] });
