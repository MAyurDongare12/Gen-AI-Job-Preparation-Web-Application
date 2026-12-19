import { createContext } from 'react';

export const ThemeContext = createContext({
    themeMode: 'light',
    setThemeMode: () => {},
    resolvedTheme: 'light'
});

export default ThemeContext;
