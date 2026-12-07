/// <reference no-default-lib="true"/>
// Fixture kit (synthetic): a tiny stand-in for TypeScript's DOM lib, enough for the build tests.

interface CanvasRenderingContext2D {
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
}
interface HTMLElement {
  textContent: string | null;
  appendChild<T>(child: T): T;
}
interface HTMLCanvasElement extends HTMLElement {
  width: number;
  height: number;
  getContext(id: "2d"): CanvasRenderingContext2D | null;
}
interface Document {
  readonly body: HTMLElement;
  createElement(tag: "canvas"): HTMLCanvasElement;
  createElement(tag: string): HTMLElement;
}
declare var document: Document;
interface Window {
  readonly document: Document;
}
declare var window: Window & typeof globalThis;
declare var self: Window & typeof globalThis;
interface Performance {
  now(): number;
}
declare var performance: Performance;
interface Console {
  log(...data: any[]): void;
}
declare var console: Console;
declare function fetch(url: string): Promise<unknown>;
declare function requestAnimationFrame(cb: (time: number) => void): number;
declare function setTimeout(cb: () => void, ms?: number): number;
declare function setInterval(cb: () => void, ms?: number): number;
declare class Worker {
  constructor(url: string);
}
declare class WebSocket {
  constructor(url: string);
}
