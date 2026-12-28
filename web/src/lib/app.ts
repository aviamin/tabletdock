import { createContext, useContext } from 'react';
import type { MeDTO, TodoDTO, WeatherDTO } from '@shared';

/** What the whole app shares besides the live desk state (useDesk). */
export interface AppState {
  /** False once the connection to the PC drops. */
  online: boolean;
  me: MeDTO;
  weather: WeatherDTO | null;
  /** null until loaded; '' when none is set. */
  city: string | null;
  todos: readonly TodoDTO[];
  setTodos(next: TodoDTO[]): void;
}

export const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(AppContext);
  if (!v) throw new Error('useApp needs <App>');
  return v;
}
