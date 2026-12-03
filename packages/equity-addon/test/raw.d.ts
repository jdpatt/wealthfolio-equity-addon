declare module "*?raw" {
  const text: string;
  export default text;
}
declare module "react-dom/server" {
  export function renderToString(node: unknown): string;
}
