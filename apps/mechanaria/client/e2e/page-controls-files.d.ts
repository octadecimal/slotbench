// The browser tests reach the page's source, which imports these. The same as in `src`.
declare module "*.css";
declare module "*?url&no-inline" {
  const url: string;
  export default url;
}
