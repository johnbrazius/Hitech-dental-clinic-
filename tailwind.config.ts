import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx,mdx}", "./content/**/*.mdx"],
  theme: {
    container: { center: true, padding: { DEFAULT: "1.25rem", lg: "2rem" }, screens: { "2xl": "1240px" } },
    extend: {
      colors: {
        navy: {
          DEFAULT: "#0F2A3D",
          50: "#EEF3F6",
          100: "#D5E1E9",
          200: "#A9C0CF",
          300: "#7C9DB3",
          400: "#4F7A96",
          500: "#2E5875",
          600: "#1D4058",
          700: "#163448",
          800: "#0F2A3D",
          900: "#0A1D2B",
        },
        // Soft teal / sage secondary (accent words, icons)
        teal: {
          DEFAULT: "#2C7A72",
          50: "#EEF6F4",
          100: "#DCEDE9",
          200: "#BBDAD3",
          300: "#8FC1B7",
          400: "#5FA398",
          500: "#3C8A80",
          600: "#2C7A72",
          700: "#24635D",
          800: "#1E4F4A",
        },
        sage: { DEFAULT: "#DDEBE6", light: "#EAF3F0", dark: "#C7DDD5" },
        sand: { DEFAULT: "#F3E8DE", light: "#F8F1EA", dark: "#E9D9CA" },
        gold: { DEFAULT: "#EDB458", light: "#F4C97F", dark: "#D99A33" },
        ink: { DEFAULT: "#1F2A33", muted: "#4A5862" },
      },
      fontFamily: {
        serif: ["var(--font-serif)", "Georgia", "serif"],
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
      },
      borderRadius: { xl: "1rem", "2xl": "1.25rem", "3xl": "1.75rem" },
      boxShadow: {
        card: "0 10px 30px -12px rgba(15, 42, 61, 0.18)",
        btn: "0 4px 0 0 #0F2A3D",
        soft: "0 2px 12px rgba(15, 42, 61, 0.08)",
      },
      backgroundImage: {
        grain:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.09'/%3E%3C/svg%3E\")",
      },
      keyframes: {
        "accordion-down": { from: { height: "0" }, to: { height: "var(--radix-accordion-content-height)" } },
        "accordion-up": { from: { height: "var(--radix-accordion-content-height)" }, to: { height: "0" } },
        fadeIn: { from: { opacity: "0", transform: "translateY(8px)" }, to: { opacity: "1", transform: "none" } },
      },
      animation: {
        "accordion-down": "accordion-down 0.25s ease-out",
        "accordion-up": "accordion-up 0.25s ease-out",
      },
    },
  },
  plugins: [],
};
export default config;
