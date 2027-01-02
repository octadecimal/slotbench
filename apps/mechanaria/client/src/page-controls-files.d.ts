// What the build makes of the interface's files.
declare module "*.css";

declare module "*?url&no-inline" {
  const url: string;
  export default url;
}
