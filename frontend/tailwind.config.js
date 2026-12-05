/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      boxShadow: {
        float: "0 20px 50px rgba(12, 74, 110, 0.16)",
      },
      colors: {
        accent: {
          DEFAULT: "#0f766e",
          dark: "#115e59",
        },
      },
      keyframes: {
        rise: {
          "0%": { opacity: "0", transform: "translateY(10px)" },
          "100%": { opacity: "1", transform: "translateY(0)" },
        },
      },
      animation: {
        rise: "rise 0.35s ease-out",
      },
    },
  },
  plugins: [],
};
