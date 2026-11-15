/**
 * Content-script entry for Redesign Anything.
 *
 * This module is intentionally free of React and every UI import. It starts
 * the synchronous cache restoration, the CSS injector, and the lightweight
 * browser-message listener for inspection and capture preparation; the
 * floating toggle UI is added by a later slice through a lazy import.
 */
import { startContentScript } from "./startup";

startContentScript();
