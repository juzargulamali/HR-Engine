import type { RlsTestDatabase } from "./harness";

/**
 * These files prove the approval route of claims submitted BEFORE expense classification (row 117): that route, and every claim already on it, is unchanged.
 * A new claim can no longer enter it (expenses_round_b.rls.test.ts proves the refusal), so the files that create their fixtures through it switch the
 * requirement off in their own disposable database.
 */
export const allowUnclassifiedClaims = (db: RlsTestDatabase) => db.seed("update expense_settings set classification_required = false");
