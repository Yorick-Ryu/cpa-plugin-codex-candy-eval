declare module "*.module.css" {
  const styles: Record<string, string>;
  export default styles;
}
declare module "legacy" {
  export const credentialPlan: (
    auth: any,
  ) => { label: string; rank: number; pro?: boolean } | null;
  export const planRank: (auth: any) => number;
  export const unavailableReason: (auth: any) => string;
}
interface Window {
  CANDY_CONFIG: any;
  markdownit: any;
  markdownItCjkFriendly: any;
  texmath: any;
  temml: any;
}
