import "./style.css";
import { Game } from "./game/Game";

const canvas = document.querySelector<HTMLCanvasElement>("#game-canvas");
if (!canvas) throw new Error("Game canvas was not created.");

type Level1RuntimeWindow = Window & { __level1Game?: Game };
const runtimeWindow = window as Level1RuntimeWindow;
runtimeWindow.__level1Game?.dispose();

const game = new Game(canvas);
runtimeWindow.__level1Game = game;
void game.start();

const hot = (import.meta as ImportMeta & { hot?: { dispose(callback: () => void): void } }).hot;
if (hot) {
  hot.dispose(() => {
    game.dispose();
    if (runtimeWindow.__level1Game === game) delete runtimeWindow.__level1Game;
  });
}
