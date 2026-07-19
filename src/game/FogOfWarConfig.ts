export const FOG_MASK_RESOLUTION = 64;
export const FOG_UPDATE_INTERVAL_MS = 100;
export const FOG_VISION_RADIUS = 24;
export const FOG_SOFT_EDGE_RADIUS = 6;
export const FOG_DARKNESS_MULTIPLIER = 1.8;
export const FOG_DENSITY_MULTIPLIER = .91;
export const FOG_VISIBLE_OPACITY = 0;
const BASE_FOG_UNEXPLORED_OPACITY = .9;
// Exploration is persistent: once a cell has been revealed it remains clear.
export const FOG_EXPLORED_OPACITY = 0;
export const FOG_UNEXPLORED_OPACITY = Math.min(1, BASE_FOG_UNEXPLORED_OPACITY * FOG_DARKNESS_MULTIPLIER)
  * FOG_DENSITY_MULTIPLIER;
