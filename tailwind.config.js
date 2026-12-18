/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        pos: '#0f9d58',
        neg: '#d93025',
        ink: {
          900: '#0b0d10',
          700: '#2b3138',
          500: '#5b6572',
          400: '#8b95a1',
          300: '#c3cad3',
          200: '#e6e9ee',
          100: '#f1f3f6',
          50: '#f8f9fb',
        },
      },
      fontFamily: {
        sans: [
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'Segoe UI',
          'Roboto',
          'Helvetica Neue',
          'Arial',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(11, 13, 16, 0.04)',
      },
    },
  },
  plugins: [],
};
