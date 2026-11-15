/**
 * The timer functions the bridge, follower, and keep-alive code needs.
 *
 * Tests inject an implementation backed by `vi.useFakeTimers()` or advance
 * the real globals, so no module reaches the global scheduler directly.
 */
export interface TimerApi {
	setInterval(callback: () => void, milliseconds: number): unknown;
	clearInterval(handle: unknown): void;
	setTimeout(callback: () => void, milliseconds: number): unknown;
	clearTimeout(handle: unknown): void;
}

/**
 * Production timers.
 *
 * The functions resolve the globals at call time, so fake timers installed
 * after this module loaded still intercept every scheduled callback.
 */
export const systemTimers: TimerApi = {
	setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
	clearInterval: (handle) => {
		clearInterval(handle as ReturnType<typeof setInterval>);
	},
	setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
	clearTimeout: (handle) => {
		clearTimeout(handle as ReturnType<typeof setTimeout>);
	},
};
