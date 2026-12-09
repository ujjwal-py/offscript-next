export const config = {
  jwt_secret: process.env.JWT_SECRET || "",
  database_url: process.env.DATABASE_URL || "",
  /** Directory (on disk) where post images are stored. Served at /uploads. */
  upload_dir: process.env.UPLOAD_DIR || "uploads",
  node_env: process.env.NODE_ENV || "development",
  /** Auto-moderation is opt-in: requires the flag, a key and a model. */
  moderation_enabled: process.env.MODERATION_ENABLED === "true",
  moderation_model: process.env.MODERATION_MODEL || "google/gemma-4-31b-it:free",
  moderation_fallback_models: (process.env.MODERATION_FALLBACK_MODELS ??
    "nvidia/nemotron-3.5-super-vl:free,google/gemma-4-26b-a4b-it:free")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean),
  moderation_confidence: Number(process.env.MODERATION_CONFIDENCE ?? 0.7),
  moderation_timeout_ms: Number(process.env.MODERATION_TIMEOUT_MS ?? 20000),
  openrouter_api_key: process.env.OPENROUTER_API_KEY || "",
  openrouter_base_url: process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1"
};
