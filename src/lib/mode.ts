/** True for the browser-only build (GitHub Pages): no server, no API routes. */
export const STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';
