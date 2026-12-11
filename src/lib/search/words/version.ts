/**
 * The version of the word cutter's output. Search stores it with each row
 * from USE-138, so rows cut by an older cutter can be found and cut again.
 *
 * Raise it whenever any text's lexemes or positions change: the parser, the
 * character table, the stop words or the stemmer. version.test.ts holds a
 * digest of the output and fails until it is raised with the digest. Adding
 * texts to that digest raises it too, since a version's digest never
 * changes: version 2 cuts as version 1 did (versions.txt).
 */
export const TOKENIZER_VERSION = 2;
