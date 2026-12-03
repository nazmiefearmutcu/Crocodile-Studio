declare module 'node:test' {
  export interface TestContext {
    name?: string;
  }
  export function test(name: string, fn: (ctx: TestContext) => void | Promise<void>): void;
  export function describe(name: string, fn: () => void): void;
  export function it(name: string, fn: (ctx: TestContext) => void | Promise<void>): void;
  export default test;
}

declare module 'node:assert/strict' {
  const assert: {
    (value: unknown, message?: string | Error): asserts value;
    ok(value: unknown, message?: string | Error): asserts value;
    equal<T>(actual: T, expected: T, message?: string | Error): void;
    notEqual<T>(actual: T, expected: T, message?: string | Error): void;
    deepEqual<T>(actual: T, expected: T, message?: string | Error): void;
    match(value: string, regexp: RegExp, message?: string | Error): void;
    throws(block: () => unknown, error?: RegExp | Function | Error, message?: string | Error): void;
  };
  export default assert;
}
