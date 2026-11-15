/**
 * Content-script entry for Redesign Anything.
 *
 * This module is intentionally free of React and every UI import. It only
 * starts the synchronous cache restoration and the CSS injector; the floating
 * toggle UI is added by a later slice through a lazy import.
 */
import { startContentScript } from "./startup";

startContentScript();
