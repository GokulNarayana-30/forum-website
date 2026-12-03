// Types for pages-lib.mjs, so src/app/static-pages.spec.ts type-checks against the .mjs import.
export declare const STATIC_PAGES: readonly string[];
export declare const CLIENT_ONLY_ROUTES: readonly string[];
export declare const DETAIL_ROUTE: string;
export declare function isSafeItemId(id: string): boolean;
export declare function pageUrl(origin: string, base: string, path: string): string;
export declare function isNoindex(html: string): boolean;
export declare function withCanonical(html: string, url: string): string;
export declare function withNoindex(html: string): string;
export declare function sitemapXml(urls: readonly string[]): string;
export declare function linkedTestIds(html: string): string[];
export declare function catalogPageProblems(kind: 'detail' | 'tests', html: string): string[];
