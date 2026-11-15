/**
 * Runtime resolution of the standard `URLPattern` constructor.
 *
 * Chrome provides a native `URLPattern`, and current Node.js versions expose
 * one too. Only when the runtime has no native constructor does this module
 * load `urlpattern-polyfill`, so the matcher never depends on a hand-written
 * approximation of URLPattern semantics.
 *
 * The fallback is resolved during module evaluation, before any caller can use
 * the matcher. This keeps `matchesUrl` synchronous for cache restoration and
 * authoritative reconciliation.
 */

/** Structural subset of a compiled `URLPattern` that the matcher needs. */
export interface UrlPatternLike {
	test(input: string): boolean;
}

/** Constructor shape shared by the native API and the polyfill. */
export interface UrlPatternConstructor {
	new (input: string): UrlPatternLike;
}

function nativeConstructor(): UrlPatternConstructor | undefined {
	const candidate = (globalThis as { URLPattern?: unknown }).URLPattern;
	return typeof candidate === "function"
		? (candidate as UrlPatternConstructor)
		: undefined;
}

let polyfillConstructor: UrlPatternConstructor | undefined;

if (!nativeConstructor()) {
	try {
		const { URLPattern } = await import("urlpattern-polyfill");
		polyfillConstructor = URLPattern as unknown as UrlPatternConstructor;
	} catch {
		// A missing polyfill must not break rule evaluation; URLPattern rules
		// then fail closed in `matchesUrl`.
		polyfillConstructor = undefined;
	}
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
