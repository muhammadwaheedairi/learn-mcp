// Type declarations for Vite's ?raw imports
declare module "*.html?raw" {
  const content: string;
  export default content;
}
