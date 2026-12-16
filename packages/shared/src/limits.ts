export const ROOM_LIMITS = {
  MAX_PARTICIPANTS: 15,
  MAX_TOTAL_FILES: 50,
  MAX_PDF_SLOTS: 50,
  MAX_IMAGE_SLOTS: 40,
  MAX_VIDEO_SLOTS: 20,
  MAX_OTHER_SLOTS: 30,
  MAX_PANELS: 4,
  MAX_PDF_BYTES: 50 * 1024 * 1024, // 50 MB (streamed via HTTP 206 Range + PDF.js on-demand)
  MAX_IMAGE_BYTES: 20 * 1024 * 1024, // 20 MB
  MAX_VIDEO_BYTES: 150 * 1024 * 1024, // 150 MB (2 MB chunked upload + HTTP 206 Range streaming)
  MAX_OTHER_BYTES: 50 * 1024 * 1024, // 50 MB
  UPLOAD_CHUNK_BYTES: 2 * 1024 * 1024, // 2 MB chunked upload keeps Cloudflare Worker RAM < 6 MB
  MAX_RECORDING_MINUTES: 60,
  SCREEN_RECORDING_BPS: 450_000, // 450 kbps keeps text crisp & stretches 10GB R2 to ~50+ hrs
  MAX_GLOBAL_R2_BYTES: 9 * 1024 * 1024 * 1024, // 9.0 GB hard cap under 10 GB R2 free tier
  RETENTION_DAYS: 3, // 72-hour auto-expiry to protect ₹0 budget
  PASSCODE_LENGTH: 6,
  CURSOR_THROTTLE_MS: 22, // ~45 Hz low-latency streaming + 120-240fps client rAF exponential smoothing
} as const;

export const PASSCODE_CHARSET = {
  UPPER: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  LOWER: 'abcdefghijkmnopqrstuvwxyz',
  DIGITS: '23456789',
  SYMBOLS: '!@#$%&*?',
} as const;
