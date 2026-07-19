import { FOG_DENSITY_MULTIPLIER } from "./FogOfWarConfig";

export const MINIMAP_BASE_WIDTH = 200;
export const MINIMAP_UPDATE_INTERVAL_MS = 50;
export const MINIMAP_UNEXPLORED_OPACITY = .92 * FOG_DENSITY_MULTIPLIER;
// Keep the minimap in sync with the persistent world exploration reveal.
export const MINIMAP_EXPLORED_OPACITY = 0;
