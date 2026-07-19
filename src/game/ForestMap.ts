export type RealmName = "MAIN" | "TORN";

export type MapPoint = {
  x: number;
  z: number;
};

export type TreeSite = MapPoint & {
  name: string;
  region: string;
  y: number;
  yaw: number;
  trunkHeight: number;
  trunkWidth: number;
  canopyScale: [number, number, number];
};
