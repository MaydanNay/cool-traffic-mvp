import localFont from "next/font/local";

/** Medeo Sans, шрифт Mimora Labs. Лицензия SIL OFL 1.1 лежит рядом: fonts/OFL.txt. */
export const medeo = localFont({
  src: "./fonts/MedeoSansVariable.woff2",
  weight: "100 900",
  variable: "--font-medeo",
  display: "swap",
});
