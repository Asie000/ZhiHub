/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "var(--canvas)",
        surface: "var(--surface)",
        ink: "var(--ink)",
        muted: "var(--muted)",
        line: "var(--line)",
        jade: "var(--jade)",
        "jade-deep": "var(--jade-deep)",
        "jade-soft": "var(--jade-soft)",
        vermilion: "var(--vermilion)",
        "vermilion-soft": "var(--vermilion-soft)",
        amber: "var(--amber)"
      },
      fontFamily: {
        sans: ['"HarmonyOS Sans SC"', '"Noto Sans SC"', '"Microsoft YaHei"', "sans-serif"],
        display: ['"Noto Serif SC"', '"Songti SC"', '"SimSun"', "serif"],
        number: ['"Bahnschrift"', '"DIN Alternate"', "sans-serif"]
      },
      boxShadow: {
        lift: "0 16px 45px rgba(24, 42, 35, 0.13)"
      }
    }
  },
  plugins: []
};
