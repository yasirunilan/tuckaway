import "server-only";

// What the rest of the app may use of the content keys (USE-134). The main
// key itself is not here: ./main-key.ts is read only inside this folder, and
// a lint rule refuses it anywhere else.

export {
  AccountKey,
  bytesForDatabase,
  keyRowFromDatabase,
  mainKeyChange,
  newWrappedCandidate,
  openAccountKey,
  requireMainKey,
  RewrapError,
  rewrapAccountKey,
  WRAPPED_KEY_BYTES,
  type WrappedKey,
} from "./account-key";
export {
  LIST_LIMITS,
  openFile,
  openList,
  openSmallFile,
  openText,
  SEALED_FILE_LABEL,
  sealedFromDatabase,
  sealFile,
  sealList,
  sealSmallFile,
  sealText,
  SealedValueError,
  type FileField,
  type ListField,
  type SealedFile,
  type SealedSmallFile,
  type SealedHex,
  type TextField,
} from "./content";
export { proveBackupSnapshot } from "./backup-proof";
export { EnvelopeError } from "./envelope";
export { AccountKeyError, ContentKeyError, type AccountKeyCode, type ContentKeyCode } from "./errors";
export { CONTENT_FIELDS, type ContentField, type SearchField } from "./fields";
export { isScramblable, MAX_VECTOR_LENGTH, type ScrambledVector } from "./vector";
