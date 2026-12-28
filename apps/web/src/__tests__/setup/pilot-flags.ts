/**
 * Existing unit tests exercise the LMS and claims modules in ON mode.
 * Production defaults stay OFF (missing/malformed flag); the dedicated
 * pilot-scope tests stub the flags to verify OFF and ON explicitly.
 */
process.env.CRM_PILOT_LEARNING_ENABLED = '1'
process.env.CRM_PILOT_CLAIMS_ENABLED = '1'
