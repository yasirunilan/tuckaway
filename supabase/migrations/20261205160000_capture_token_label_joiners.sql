-- Capture token labels: allow the zero-width joiner and non-joiner where real
-- text needs them.
--
-- The first label rule refused both everywhere. That rejects ordinary words:
-- Sinhala conjuncts are written with a joiner, Persian uses the non-joiner
-- inside words, and several emoji are two pictures held by a joiner.
--
-- U+200C and U+200D are now allowed when, and only when, each one stands
-- directly between two characters that are themselves allowed and visible:
-- not at the start or the end, not beside another joiner or non-joiner, and
-- not beside a space, a filler or a variation selector. Used that way they
-- change how their neighbours join and cannot hide text or stand alone.
-- Everything else in the rule is as it was.
--
-- The check is replaced in one statement. The new rule accepts every label
-- the old one accepted, so no existing row can fail it.
--
-- The same rule is in src/lib/tokens/label.ts. tests/db/tokens.test.ts runs
-- one set of labels through both. Change them together.
--
-- Three lists appear below, by code point:
--   refused anywhere:  \x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F
--                      \x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB
--                      \x1D173-\x1D17A\xE0000-\xE007F
--   blank:             \x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5
--                      \x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800
--                      \x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF
--   joiners:           \x200C\x200D
-- A visible character is one in none of the three: the long bracket
-- expression that starts with ^ and is used three times.

alter table public.capture_tokens
  drop constraint capture_tokens_label_is_plain,
  add constraint capture_tokens_label_is_plain check (
    -- nothing from the refused list
    label !~ '[\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F]'
    -- at least one visible character
    and label ~ '[^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D]'
    -- no joiner or non-joiner without a visible character directly before it
    and label !~ '(?<![^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D])[\x200C\x200D]'
    -- and none without a visible character directly after it
    and label !~ '[\x200C\x200D](?![^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D])'
  );
