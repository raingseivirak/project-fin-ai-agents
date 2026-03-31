import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './app/**/*.{ts,tsx}',
    './components/**/*.{ts,tsx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg:      '#080d18',
        surface: '#0f1929',
        border:  '#1e2d45',
        accent:  '#38bdf8',
      },
    },
  },
  plugins: [],
};

export default config;
