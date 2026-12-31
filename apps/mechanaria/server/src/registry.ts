import { backendRegistryFor } from "mechanaria-game-folder";

/**
 * Every module and group library of the server. A document links only to these. The
 * picker needs the math package, which is read once and not for each request. A test
 * can give a wallet that fails.
 */
export const registryFor = backendRegistryFor;
