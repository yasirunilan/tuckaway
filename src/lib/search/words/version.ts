/**
 * The version of the words search stores for a text. Each row keeps the
 * version that made its words (`words_version`, USE-138), so rows made by an
 * older one can be found and made again.
 *
 * Raise it whenever any text's words change: the parser, the character
 * table, the stop words, the stemmer, the rules of pieces.ts, or the fields,
 * beginnings and limits of terms.ts. version.test.ts holds digests of the
 * output and fails until it is raised. More test texts alone do not raise
 * it: they go in a new set, with a line of its own for the same version.
 */
export const TOKENIZER_VERSION = 2;
