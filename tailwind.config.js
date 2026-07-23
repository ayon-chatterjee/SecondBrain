/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // Warm cream / paper palette
        paper: {
          DEFAULT: "#faf6ef",
          50: "#fdfbf7",
          100: "#faf6ef",
          200: "#f3ebdd",
          300: "#e9ddc8",
        },
        ink: {
          DEFAULT: "#3a352e",
          soft: "#6b6459",
          faint: "#9a9285",
        },
        // Single amber / terracotta accent
        accent: {
          DEFAULT: "#c96f3f",
          hover: "#b85f31",
          soft: "#f0d9c8",
          faint: "#f7ebe2",
        },
        card: "#ffffff",
        line: "#ece3d5",
      },
      fontFamily: {
        sans: ['"Inter"', "ui-sans-serif", "system-ui", "-apple-system", "sans-serif"],
        serif: ['"Newsreader"', "Georgia", "ui-serif", "serif"],
      },
      borderRadius: {
        "2xl": "1.1rem",
        "3xl": "1.5rem",
      },
      boxShadow: {
        soft: "0 1px 2px rgba(58,53,46,0.04), 0 4px 16px rgba(58,53,46,0.06)",
        "soft-lg": "0 2px 4px rgba(58,53,46,0.05), 0 12px 32px rgba(58,53,46,0.09)",
        card: "0 1px 3px rgba(58,53,46,0.05), 0 1px 2px rgba(58,53,46,0.04)",
      },
      maxWidth: {
        prose: "46rem",
      },
    },
  },
  plugins: [],
};
