import React, { useEffect, useState } from 'react';
import ThemeContext from './ThemeContext.js';

export const ThemeProvider = ({ children }) => {
    const [themeMode, setThemeMode] = useState(() => {
        try {
            return localStorage.getItem('app-theme') || 'light';
        } catch {
            return 'light';
        }
    });

    const [resolvedTheme, setResolvedTheme] = useState(() => {
        if (themeMode === 'system') {
            return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        }
        return themeMode === 'dark' ? 'dark' : 'light';
    });

    useEffect(() => {
        const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

        const applyTheme = (mode) => {
            let active = mode;
            if (mode === 'system') {
                active = mediaQuery.matches ? 'dark' : 'light';
            }
            setResolvedTheme(active);
            document.documentElement.setAttribute('data-theme', active);
            document.documentElement.style.colorScheme = active;

            try {
                localStorage.setItem('app-theme', mode);
            } catch (err) {
                console.warn('Unable to persist theme to localStorage', err);
            }
        };

        applyTheme(themeMode);

        const handleSystemChange = () => {
            if (themeMode === 'system') {
                applyTheme('system');
            }
        };

        if (mediaQuery.addEventListener) {
            mediaQuery.addEventListener('change', handleSystemChange);
            return () => mediaQuery.removeEventListener('change', handleSystemChange);
        } else if (mediaQuery.addListener) {
            mediaQuery.addListener(handleSystemChange);
            return () => mediaQuery.removeListener(handleSystemChange);
        }
    }, [themeMode]);

    return (
        <ThemeContext.Provider value={{ themeMode, setThemeMode, resolvedTheme }}>
            {children}
        </ThemeContext.Provider>
    );
};

export default ThemeProvider;
