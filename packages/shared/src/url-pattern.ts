/**
 * Runtime resolution of the standard `URLPattern` constructor.
 *
 * Chrome provides a native `URLPattern`, and current Node.js versions expose
 * one too. The polyfill is imported statically because service workers must
 * not use top-level `await` (MV3 registration fails), and `resolveUrlPattern`
 * still prefers the native constructor when one exists.
 *
 * The constructor is resolved during module evaluation, before any caller can
 * use the matcher. This keeps `matchesUrl` synchronous for cache restoration
 * and authoritative reconciliation.
 */

/** Structural subset of a compiled `URLPattern` that the matcher needs. */
export interface UrlPatternLike {
	test(input: string): boolean;
}

/** Constructor shape shared by the native API and the polyfill. */
export interface UrlPatternConstructor {
	new (input: string): UrlPatternLike;
}

import { URLPattern as URLPatternPolyfill } from "urlpattern-polyfill";

function nativeConstructor(): UrlPatternConstructor | undefined {
	const candidate = (globalThis as { URLPattern?: unknown }).URLPattern;
	return typeof candidate === "function"
		? (candidate as UrlPatternConstructor)
		: undefined;
}

let polyfillConstructor: UrlPatternConstructor | undefined;

if (!nativeConstructor()) {
	polyfillConstructor =
		URLPatternPolyfill as unknown as UrlPatternConstructor;
}

/**
 * Return the standard `URLPattern` constructor that is available at call time.
 *
 * The native constructor is always preferred, including when page or host code
 * installs a polyfill on the global object after this module was evaluated.
 */
export function resolveUrlPatternConstructor():
	| UrlPatternConstructor
	| undefined {
	return nativeConstructor() ?? polyfillConstructor;
}
