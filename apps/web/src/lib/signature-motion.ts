/** Shared motion presets in seconds. No extra animation dependency. */
export const signatureMotion = {
  fast: { duration: 0.1, ease: "easeOut" as const },
  standard: { duration: 0.15, ease: "easeOut" as const },
  dialog: { duration: 0.18, ease: "easeOut" as const },
  panel: { duration: 0.2, ease: "easeOut" as const },
  indicator: { type: "spring" as const, stiffness: 380, damping: 32 },
}
