declare module "*.css";
declare module "*.jpg";
declare module "*.jpeg";
declare module "*.png";
declare module "*.gif";
declare module "*.webp";

// Variáveis de ambiente embutidas no build (ver `client/build.mjs`).
// `VITE_API_URL` é a base da API; ausente = mesma origem.
interface ImportMetaEnv {
  VITE_API_URL?: string;
}
interface ImportMeta {
  env: ImportMetaEnv;
}
