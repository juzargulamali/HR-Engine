/** Replaces the amounts in a piece of payroll text with "hidden", leaving dates, counts and words alone: "AED 4000.00 (2 people)" reads "AED hidden (2 people)". */
export function maskFigures(text: string): string {
  return text
    .replace(/\b([A-Z]{3}) -?\d[\d,]*(\.\d+)?/g, "$1 hidden")
    .replace(/(?<![\d.,-])-?\d[\d,]*\.\d{2}(?![\d])/g, "hidden");
}
