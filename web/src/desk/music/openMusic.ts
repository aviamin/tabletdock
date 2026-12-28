/**
 * How a Desk panel opens the Music screen: Desk provides its opener to everything on its grid, so the music
 * panel calls useOpenMusic() on a tap. Outside Desk it does nothing.
 */
import { createContext, useContext } from 'react';

export const OpenMusicContext = createContext<() => void>(() => {});

export const useOpenMusic = (): (() => void) => useContext(OpenMusicContext);
