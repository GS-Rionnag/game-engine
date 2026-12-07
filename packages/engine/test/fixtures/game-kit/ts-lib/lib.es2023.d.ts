/// <reference no-default-lib="true"/>
// Fixture kit (synthetic): a tiny stand-in for TypeScript's es2023 lib, enough for the build tests. The real kit
// ships TypeScript's own lib files here.

type PropertyKey = string | number | symbol;
type Partial<T> = { [P in keyof T]?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };

interface Object {
  constructor: Function;
  toString(): string;
}
interface ObjectConstructor {
  freeze<T>(o: T): Readonly<T>;
  keys(o: object): string[];
}
declare var Object: ObjectConstructor;

interface Function {
  apply(this: Function, thisArg: any, args?: any): any;
  call(this: Function, thisArg: any, ...args: any[]): any;
  bind(this: Function, thisArg: any, ...args: any[]): any;
  readonly name: string;
}
interface FunctionConstructor {
  new (...args: string[]): Function;
  (...args: string[]): Function;
}
declare var Function: FunctionConstructor;
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments {
  [index: number]: any;
  length: number;
}

interface String {
  readonly length: number;
  toUpperCase(): string;
}
interface StringConstructor {
  (v?: any): string;
}
declare var String: StringConstructor;
interface Boolean {}
interface Number {
  toFixed(digits?: number): string;
}
interface RegExp {}

interface Array<T> {
  length: number;
  [n: number]: T;
  push(...items: T[]): number;
  map<U>(f: (v: T, i: number) => U): U[];
  join(sep?: string): string;
}
interface ReadonlyArray<T> {
  readonly length: number;
  readonly [n: number]: T;
}
interface ArrayConstructor {
  isArray(a: any): a is any[];
}
declare var Array: ArrayConstructor;
interface TemplateStringsArray extends ReadonlyArray<string> {
  readonly raw: readonly string[];
}

interface Math {
  random(): number;
  floor(x: number): number;
  max(...values: number[]): number;
}
declare var Math: Math;
interface Date {
  getTime(): number;
}
interface DateConstructor {
  new (value?: number | string): Date;
  now(): number;
}
declare var Date: DateConstructor;

interface Promise<T> {
  then<R>(f: (value: T) => R): Promise<R>;
}
interface PromiseConstructor {
  resolve(): Promise<void>;
}
declare var Promise: PromiseConstructor;

interface Uint8Array {
  readonly length: number;
  [index: number]: number;
}
interface JSON {
  stringify(value: any): string;
  parse(text: string): any;
}
declare var JSON: JSON;
interface Error {
  name: string;
  message: string;
}
interface ErrorConstructor {
  new (message?: string): Error;
}
declare var Error: ErrorConstructor;
declare function eval(x: string): any;
