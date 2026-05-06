// Backwards-compatible re-export. v1 callers continue to import buildFeatureRows
// and bucket from this module. The canonical implementation now lives in
// src/features/pipeline.js, which produces both legacy state strings and rich
// vectors used by the DQN agent.
export { buildFeatureRows, bucket, FEATURE_VECTOR_NAMES } from './features/pipeline.js';
