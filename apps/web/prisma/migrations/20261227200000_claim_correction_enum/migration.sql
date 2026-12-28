-- Commit the enum addition before referring to it in CHECK constraints.
ALTER TYPE public."FinanceEntryType" ADD VALUE 'CORRECTION';
