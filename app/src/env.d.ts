/// <reference types="vite/client" />
declare const __APP_VERSION__: string;

declare module '*.yaml' {
  const value: unknown;
  export default value;
}
